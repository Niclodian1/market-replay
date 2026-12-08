"""精确十进制列类型与格式化辅助（PG NUMERIC(32, 12) / SQLite VARCHAR(64)）。"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation, ROUND_HALF_EVEN
from typing import Any

from sqlalchemy import Numeric, String
from sqlalchemy.types import TypeDecorator

MAX_PRECISION = 32
MAX_SCALE = 12
MAX_INT_DIGITS = MAX_PRECISION - MAX_SCALE  # 20
_QUANT_12 = Decimal("0.000000000001")


def normalize_decimal(value: Decimal) -> Decimal:
    """规范化有限 Decimal：去掉无意义的小数尾零，消除科学计数法，归一化 -0。"""
    if not value.is_finite():
        raise ValueError(f"Decimal value must be finite, got {value!r}")
    if value == 0:
        return Decimal("0")
    tup = value.as_tuple()
    exp = tup.exponent
    if isinstance(exp, int) and exp > 0:
        # e.g. Decimal("1E+2") -> Decimal("100")
        return value.quantize(Decimal("1"))
    if isinstance(exp, int) and exp < 0:
        s = format(value, "f").rstrip("0").rstrip(".")
        if s in ("", "-0"):
            return Decimal("0")
        return Decimal(s)
    return value


def quantize_decimal(value: Decimal, scale: int = MAX_SCALE) -> Decimal:
    """量化到不超过 scale 位小数并去掉尾零。"""
    if not value.is_finite():
        raise ValueError(f"Decimal value must be finite, got {value!r}")
    if scale < 0 or scale > MAX_SCALE:
        raise ValueError(f"scale must be in [0, {MAX_SCALE}], got {scale}")
    step = Decimal(1).scaleb(-scale)
    return normalize_decimal(value.quantize(step, rounding=ROUND_HALF_EVEN))


def parse_exact_decimal(value: Any) -> Decimal:
    """将 Decimal / str / int 转为经过有限性与精度校验的 Decimal（禁止 bool 与 float）。"""
    if isinstance(value, bool):
        raise TypeError("bool is not a valid ExactDecimal value")
    if isinstance(value, float):
        raise TypeError("float is not allowed for ExactDecimal; pass Decimal or str")
    if isinstance(value, Decimal):
        dec = value
    elif isinstance(value, (int, str)):
        text = str(value).strip()
        if not text:
            raise ValueError("Empty string is not a valid ExactDecimal")
        try:
            dec = Decimal(text)
        except InvalidOperation as exc:
            raise ValueError(f"Invalid decimal literal: {value!r}") from exc
    else:
        raise TypeError(f"Unsupported ExactDecimal type: {type(value).__name__}")

    dec = normalize_decimal(dec)
    tup = dec.as_tuple()
    assert isinstance(tup.exponent, int)
    scale = max(0, -tup.exponent)
    if scale > MAX_SCALE:
        raise ValueError(f"ExactDecimal scale {scale} exceeds max {MAX_SCALE}: {dec!r}")
    int_digits = max(1, len(tup.digits) - scale)
    if int_digits > MAX_INT_DIGITS:
        raise ValueError(f"ExactDecimal integer digits {int_digits} exceeds max {MAX_INT_DIGITS}: {dec!r}")
    return dec


def decimal_to_str(value: Decimal | None) -> str | None:
    """将 Decimal 转为不含科学计数法与无意义尾零的字符串；None 返回 None。"""
    if value is None:
        return None
    dec = normalize_decimal(value)
    return format(dec, "f")


class ExactDecimal(TypeDecorator[Decimal]):
    """PostgreSQL 用 NUMERIC(32, 12)，SQLite 用 VARCHAR(64) 精确字符串存储。"""

    impl = Numeric(MAX_PRECISION, MAX_SCALE)
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "sqlite":
            return dialect.type_descriptor(String(64))
        return dialect.type_descriptor(Numeric(MAX_PRECISION, MAX_SCALE))

    def process_bind_param(self, value: Any, dialect) -> Any:
        if value is None:
            return None
        dec = parse_exact_decimal(value)
        if dialect.name == "sqlite":
            s = format(dec, "f")
            if len(s) > 64:
                raise ValueError(f"ExactDecimal string exceeds VARCHAR(64): {s!r}")
            return s
        return dec

    def process_result_value(self, value: Any, dialect) -> Decimal | None:
        if value is None:
            return None
        if isinstance(value, Decimal):
            return normalize_decimal(value)
        return normalize_decimal(Decimal(str(value)))
