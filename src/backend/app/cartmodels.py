"""Картриджи: канонизация моделей МФУ и эвристики подсказок совместимости (B1).

Живые значения атрибута модели у МФУ разноформатны: ведущие/двойные пробелы
(`" TASKalfa 2554ci"`), кириллические омоглифы в латинских именах
(`"M5521сdn"` с кириллической «с»). Бизнес-логика жёсткой совместимости
оперирует только каноническими строками MfpModel.canonical; сырые значения
складируются в MfpModel.aliases (raw -> количество встречаний).
"""
from __future__ import annotations

import re
import unicodedata

# Кириллица -> латиница только для букв, визуально совпадающих с латинскими
# гифами в обозначениях моделей (полный транслит здесь вреден).
_HOMOGLYPHS = str.maketrans({
    "а": "a", "б": "b", "е": "e", "к": "k", "м": "m",
    "н": "h", "о": "o", "р": "p", "с": "c", "т": "t",
    "у": "y", "х": "x", "і": "i", "ј": "j", "ґ": "g",
})

# Отбрасываемые слова-бренды: серия/модель важнее производителя.
_DROP_WORDS = {"kyocera"}


def normalize_model(raw: str | None) -> str:
    """'Kyocera  TASKalfa 2554ci ' -> 'taskalfa-2554ci'; '' -> ''.

    NFKC схлопывает полноширинные символы/лигатуры, casefold — регистр, словарь
    омоглифов лечит кириллицу в латинских идентификаторах, не-алфавитно-
    цифровые последовательности становятся одним дефисом.
    """
    s = unicodedata.normalize("NFKC", raw or "").casefold().translate(_HOMOGLYPHS)
    words = [w for w in re.split(r"[\s]+", s) if w and w not in _DROP_WORDS]
    s = "-".join(words)
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return re.sub(r"-{2,}", "-", s).strip("-")


# ---------------------------------------------------------------------------
# Эвристики suggest-compat: подсказка (не истина!). Правила по сериям Kyocera:
# TK-1xxx — монохромные Ecosys M2xxx/M3xxx; TK-5xxx — цветные M55xx;
# TK-8xxx — TASKalfa. Совпадение по подстроке канона модели МФУ.
# ---------------------------------------------------------------------------
def suggest_mfp_canonicals(cart_model: str) -> list[tuple[str, str]]:
    """Для модели картриджа — [(подстрока канона, причина), ...]."""
    model = normalize_model(cart_model)
    out: list[tuple[str, str]] = []
    if model.startswith("tk-1"):
        out.append(("2040", "серия TK-1xxx ↔ Ecosys M2040dn"))
        out.append(("3040", "серия TK-1xxx ↔ Ecosys M3040dn"))
    if model.startswith("tk-5"):
        out.append(("5521", "серия TK-5xxx ↔ Ecosys M5521cdn"))
        out.append(("5526", "серия TK-5xxx ↔ Ecosys M5526cdw"))
    if model.startswith("tk-8"):
        out.append(("taskalfa", "серия TK-8xxx ↔ TASKalfa"))
    return out
