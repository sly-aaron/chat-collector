#!/usr/bin/env python3
"""导出 QQ 头像映射（uid → 头像 URL），供 qqflow 读取。

数据来源（已用 16 字节 key + reserve=48/kdf=4000 解密验证）：
  profile_info.db  profile_info_v6: "1000"=uid, "1002"=uin, "20002"=昵称, "20004"=头像 URL
  group_info.db    group_list:       "60001"=群号, "60007"=群名

产出：archive/qq-avatars.json
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sqlite3
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))

SQL_USERS = (
    'SELECT "1000", "20004" FROM profile_info_v6 '
    'WHERE "20004" IS NOT NULL AND "20004" <> \'\''
)
SQL_GROUPS = 'SELECT "60001", "60007" FROM group_list'


def load_qqdec():
    spec = importlib.util.spec_from_file_location("qqdec", os.path.join(HERE, "qqdec.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def decrypt(db: str, key: str, out: str) -> None:
    qqdec = load_qqdec()
    data = open(db, "rb").read()
    qqdec.decrypt_all(data, key.encode("utf-8"), 48, 4000, out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--nt-db", default=os.environ.get("QQ_NT_DB_DIR", ""),
                    help="nt_qq/nt_db 目录；默认取环境变量 QQ_NT_DB_DIR")
    ap.add_argument("--key", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--tmp", default=os.path.join(os.path.dirname(HERE), "..", ".tmp"))
    args = ap.parse_args()

    tmp = os.path.abspath(args.tmp)
    os.makedirs(tmp, exist_ok=True)
    users: dict[str, str] = {}
    groups: dict[str, str] = {}

    prof = os.path.join(args.nt_db, "profile_info.db")
    if os.path.exists(prof):
        plain = os.path.join(tmp, "qq_profile_plain.db")
        decrypt(prof, args.key, plain)
        con = sqlite3.connect(plain)
        rows = con.execute(SQL_USERS).fetchall()
        print(f"profile rows: {len(rows)}")
        for uid, url in rows:
            u = str(url or "").strip()
            if uid and u.startswith("http"):
                users[str(uid)] = u
        con.close()

    grp = os.path.join(args.nt_db, "group_info.db")
    if os.path.exists(grp):
        plain = os.path.join(tmp, "qq_group_plain.db")
        decrypt(grp, args.key, plain)
        con = sqlite3.connect(plain)
        rows = con.execute(SQL_GROUPS).fetchall()
        print(f"group rows: {len(rows)}")
        for code, _name in rows:
            if not code:
                continue
            uin = str(code)
            groups[uin] = f"https://p.qlogo.cn/gh/{uin}/{uin}/640"
        con.close()

    payload = {"users": users, "groups": groups, "generatedAt": int(time.time())}
    out = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    print(f"wrote {out}: users={len(users)} groups={len(groups)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
