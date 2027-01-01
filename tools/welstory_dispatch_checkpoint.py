"""Verify a previously retained dispatch manifest against a fresh ERP readback.

This is a read-only gate. It never invents an earlier checkpoint, converts
order keys, connects to a service, or publishes operational data.
"""
import argparse
import json
import re
from datetime import date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

KEY = re.compile(r"[0-9a-f]{64}\Z")
UNITS = {"KG", "BOX", "PAC"}

def require(ok, detail):
    if not ok:
        raise ValueError(detail)

def stamp(value):
    result = datetime.fromisoformat(value)
    require(result.utcoffset() is not None, "timestamps require time zones")
    return result

def quantity(n):
    require(isinstance(n, (int, float, Decimal)) and not isinstance(n, bool), "invalid quantity")
    result = Decimal(str(n))
    require(result.is_finite() and result > 0, "invalid quantity")
    return result

def keyed(rows):
    require(isinstance(rows, list), "lines must be a list")
    result = {}
    for row in rows:
        key = row["key"]
        require(isinstance(key,str) and KEY.fullmatch(key) and key not in result, "invalid or duplicate order key")
        for field in ("name","center","store"):
            require(isinstance(row[field],str) and row[field].strip(), "missing order identity")
        require(row["unit"] in UNITS, "invalid order unit")
        box = row["boxKg"]
        result[key] = tuple(row[f] for f in ("name","center","store","unit")) + (quantity(row["qty"]), None if box is None else quantity(box))
    return result

def verify(prior, live):
    day = date.fromisoformat(prior["day"])
    require(day == date.fromisoformat(live["ship_date"]), "wrong dispatch date")
    require(stamp(prior["observed"]) == stamp(live["observed_at"]), "checkpoint is not the published revision")
    require(stamp(live["checked_at"]) >= stamp(live["observed_at"]), "inconsistent ERP timestamps")
    required = {(str(day+timedelta(days=d)), r) for d in (1, 3 if day.weekday()==4 else 2) for r in (1,2)}
    actual = [(str(date.fromisoformat(x["due"])),x["round"]) for x in prior["sources"]]
    require(len(actual)==len(required) and set(actual)==required, "baseline lacks complete source coverage")
    for entry in prior["sources"]:
        n = entry["count"]
        require(type(n) is int and n>=0, "invalid source count")
        sha = entry.get("sha256")
        require((n==0 and sha is None) or (n>0 and isinstance(sha,str) and KEY.fullmatch(sha)), "missing source evidence")
    earlier, current = keyed(prior["rows"]), keyed(live["order_lines"])
    require(earlier == current, "retained source and current ERP order lines do not exactly match")
    return {"day":str(day),"verified_lines":len(current),"status":"matched"}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("retained_baseline",type=Path)
    parser.add_argument("erp_readback",type=Path)
    args=parser.parse_args()
    try:
        print(json.dumps(verify(*[json.loads(p.read_text(encoding="utf-8"),parse_float=Decimal) for p in (args.retained_baseline,args.erp_readback)])))
    except (ValueError,KeyError,TypeError,OSError) as error:
        parser.exit(2,f"Dispatch checkpoint not verified: {error}\n")

if __name__ == "__main__":
    main()
