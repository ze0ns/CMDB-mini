"""Справочники домена картриджей (B1): mfp_model / cart_model / compat.

RBAC, нормализация/aliases (кириллица, пробелы), discover-apply,
эвристика suggest-compat, защитные 409 при удалении.
"""
from __future__ import annotations

MFP = "/api/mfp-models"
CART = "/api/cart-models"


def _mfu_type(client, auth) -> int:
    types = client.get("/api/ci/types", headers=auth("admin")).json()
    mfu = next((t for t in types if t["code"] == "mfu"), None)
    if mfu is None:
        r = client.post("/api/ci/types", json={"code": "mfu", "name": "МФУ"},
                        headers=auth("admin"))
        assert r.status_code == 201, r.text
        mfu = r.json()
    return mfu["id"]


def _create_mfu(client, auth, name: str, model_raw: str) -> int:
    tid = _mfu_type(client, auth)
    r = client.post(
        "/api/ci",
        json={"name": name, "ci_type_id": tid, "status": "in_service",
              "attributes": {"model": model_raw}},
        headers=auth("engineer"),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ---------------------------------------------------------------------------
def test_mfp_models_rbac(client, auth):
    assert client.get(MFP, headers=auth("viewer")).status_code == 200
    assert client.post(MFP, json={"display": "X"}, headers=auth("viewer")).status_code == 403
    assert client.post(MFP, json={"display": "X"}, headers=auth("engineer")).status_code == 201
    created = client.get(MFP, headers=auth("engineer")).json()
    m = next(x for x in created if x["canonical"] == "x")
    # переименование/удаление канона — admin
    assert client.patch(f"{MFP}/{m['id']}", json={"display": "X2"},
                        headers=auth("engineer")).status_code == 403
    assert client.patch(f"{MFP}/{m['id']}", json={"display": "X2"},
                        headers=auth("admin")).status_code == 200
    assert client.delete(f"{MFP}/{m['id']}", headers=auth("admin")).status_code == 204
    # в свежей БД больше ничего не было — после удаления список пуст
    assert client.get(MFP, headers=auth("admin")).json() == []


def test_mfp_model_duplicate_canonical(client, auth):
    assert client.post(MFP, json={"display": "Kyocera Ecosys M2040dn"},
                       headers=auth("engineer")).status_code == 201
    dup = client.post(MFP, json={"display": "ecosys  M2040dn"}, headers=auth("engineer"))
    assert dup.status_code == 409  # тот же канон ecosys-m2040dn (бренд-словоброшено)


def test_discover_apply_normalizes_homoglyphs(client, auth):
    _create_mfu(client, auth, "MFU-A", "M5521cdn")
    _create_mfu(client, auth, "MFU-B", "M5521сdn")   # кириллическая «с»
    _create_mfu(client, auth, "MFU-C", " TASKalfa 2554ci")  # ведущий пробел

    # dry: показывает группы, ничего не создаёт
    dry = client.post(f"{MFP}/discover", params={"apply": "false"},
                      headers=auth("admin"))
    assert dry.status_code == 200
    items = dry.json()
    by_canon = {i["canonical"]: i for i in items}
    assert by_canon["m5521cdn"]["count"] == 2
    assert by_canon["taskalfa-2554ci"]["mapped"] is False
    assert client.get(MFP, headers=auth("admin")).json() == []

    # apply: заводит канон, складывает сырьё в aliases
    r = client.post(f"{MFP}/discover", params={"apply": "true"},
                    headers=auth("admin"))
    assert r.status_code == 200
    models = client.get(MFP, headers=auth("admin")).json()
    m5521 = next(m for m in models if m["canonical"] == "m5521cdn")
    assert set(m5521["aliases"]) == {"M5521cdn", "M5521сdn"}
    assert m5521["mfp_count"] == 2
    task = next(m for m in models if m["canonical"] == "taskalfa-2554ci")
    assert task["display"] == "TASKalfa 2554ci"

    # повторный discover — уже всё mapped, новых моделей не плодит
    client.post(f"{MFP}/discover", params={"apply": "true"}, headers=auth("admin"))
    assert len(client.get(MFP, headers=auth("admin")).json()) == 2


def test_cart_model_crud_unique_ci(client, auth):
    assert client.get(CART, headers=auth("viewer")).status_code == 200
    assert client.post(CART, json={"model": "TK-1140", "color": "mono"},
                       headers=auth("viewer")).status_code == 403
    r = client.post(CART, json={"model": "TK-1140", "color": "mono",
                                "resource_pages": 15000}, headers=auth("engineer"))
    assert r.status_code == 201, r.text
    cm = r.json()
    assert cm["color"] == "mono" and cm["resource_pages"] == 15000

    # регистронезависимая уникальность имени модели
    dup = client.post(CART, json={"model": "tk-1140 ", "color": "k"},
                      headers=auth("engineer"))
    assert dup.status_code == 409

    # невалидный цвет enum
    assert client.post(CART, json={"model": "TK-X", "color": "zz"},
                       headers=auth("engineer")).status_code == 422

    p = client.patch(f"{CART}/{cm['id']}", json={"active": False},
                     headers=auth("engineer"))
    assert p.status_code == 200 and p.json()["active"] is False


def test_compat_replace_and_delete_guards(client, auth):
    mfp1 = client.post(MFP, json={"display": "M2040dn"},
                       headers=auth("engineer")).json()
    mfp2 = client.post(MFP, json={"display": "TASKalfa 2554ci"},
                       headers=auth("engineer")).json()
    cm = client.post(CART, json={"model": "TK-8115K", "color": "k"},
                     headers=auth("engineer")).json()

    # replace
    r = client.put(f"{CART}/{cm['id']}/compat", json={"mfp_model_ids": [mfp1["id"]]},
                   headers=auth("engineer"))
    assert r.status_code == 200
    assert [m["canonical"] for m in r.json()["mfp_models"]] == ["m2040dn"]

    r = client.put(f"{CART}/{cm['id']}/compat",
                   json={"mfp_model_ids": [mfp1["id"], mfp2["id"]]},
                   headers=auth("engineer"))
    assert {m["canonical"] for m in r.json()["mfp_models"]} == {"m2040dn", "taskalfa-2554ci"}

    # несуществующий id
    bad = client.put(f"{CART}/{cm['id']}/compat", json={"mfp_model_ids": [9999]},
                     headers=auth("engineer"))
    assert bad.status_code == 422

    # защита удаления: модель в связках — 409 (engineer и admin)
    assert client.delete(f"{CART}/{cm['id']}",
                         headers=auth("engineer")).status_code == 403  # только admin
    assert client.delete(f"{CART}/{cm['id']}", headers=auth("admin")).status_code == 409
    assert client.delete(f"{MFP}/{mfp1['id']}", headers=auth("admin")).status_code == 409

    # чистим compat — удаление разрешено
    client.put(f"{CART}/{cm['id']}/compat", json={"mfp_model_ids": []},
               headers=auth("engineer"))
    assert client.delete(f"{CART}/{cm['id']}", headers=auth("admin")).status_code == 204


def test_suggest_compat(client, auth):
    client.post(MFP, json={"display": "Kyocera Ecosys M2040dn"},
                headers=auth("engineer"))
    client.post(MFP, json={"display": "TASKalfa 2554ci"},
                headers=auth("engineer"))
    cm = client.post(CART, json={"model": "TK-1140", "color": "mono"},
                     headers=auth("engineer")).json()
    r = client.post(f"{CART}/{cm['id']}/suggest-compat",
                    headers=auth("admin"))
    assert r.status_code == 200
    sug = r.json()
    # tk-1xxx → 2040; taskalfa не должен попасть
    assert [s["display"] for s in sug] == ["Kyocera Ecosys M2040dn"]
    assert "TK-1xxx" in sug[0]["reason"]

    # apply — добавляет в матрицу, dry-повтор после этого пуст
    assert client.post(f"{CART}/{cm['id']}/suggest-compat", params={"apply": "true"},
                       headers=auth("admin")).status_code == 200
    detail = next(c for c in client.get(CART, headers=auth("engineer")).json()
                  if c["id"] == cm["id"])
    assert [m["canonical"] for m in detail["mfp_models"]] == ["ecosys-m2040dn"]
    assert client.post(f"{CART}/{cm['id']}/suggest-compat",
                       headers=auth("admin")).json() == []
