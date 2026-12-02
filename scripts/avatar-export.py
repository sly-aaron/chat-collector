#!/usr/bin/env python3
"""导出微信头像：把 head_image.db 解成明文，按 wxid 存成图片文件。

head_image.db 的表结构：
    CREATE TABLE head_image(username TEXT PRIMARY KEY, md5 TEXT, image_buffer BLOB, update_time INTEGER)

用法：
    python tools/avatar-export.py --passphrase <64hex> --db <head_image.db> --out archive/avatars
    python tools/avatar-export.py --keys archive/keys.json --db <head_image.db> --out archive/avatars

依赖：pycryptodome（Crypto）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import struct
import sys

from Crypto.Cipher import AES

PAGE = 4096
SALT = 16
HMAC = 64
IV = 16
PAGE1_CT = PAGE - SALT - IV - HMAC      # 4000
PAGE_CT = PAGE - IV - HMAC              # 4016


def derive(passphrase_hex: str, salt: bytes, iterations: int = 256000) -> bytes:
    return hashlib.pbkdf2_hmac("sha512", bytes.fromhex(passphrase_hex), salt, iterations, 32)


def decrypt_to_file(src: str, dst: str, passphrase_hex: str) -> int:
    data = open(src, "rb").read()
    if len(data) < PAGE:
        raise SystemExit("db too small")
    pages = len(data) // PAGE
    salt = data[:SALT]
    key = derive(passphrase_hex, salt)

    out = bytearray()
    for i in range(pages):
        page = data[i * PAGE:(i + 1) * PAGE]
        if i == 0:
            iv = page[PAGE - IV - HMAC:PAGE - HMAC]
            dec = AES.new(key, AES.MODE_CBC, iv).decrypt(page[SALT:SALT + PAGE1_CT])
            # 还原 SQLite 文件头，并把保留区补零
            out += b"SQLite format 3\x00" + dec + b"\x00" * (IV + HMAC)
        else:
            iv = page[PAGE - IV - HMAC:PAGE - HMAC]
            dec = AES.new(key, AES.MODE_CBC, iv).decrypt(page[:PAGE_CT])
            out += dec + b"\x00" * (IV + HMAC)
    open(dst, "wb").write(out)
    return pages


def guess_ext(buf: bytes) -> str:
    if buf[:2] == b"\xff\xd8":
        return "jpg"
    if buf[:4] == b"\x89PNG":
        return "png"
    if buf[:4] == b"wxgf":
        return "wxgf"
    if buf[:4] == b"GIF8":
        return "gif"
    if buf[:4] == b"RIFF":
        return "webp"
    return "bin"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--passphrase", default="")
    ap.add_argument("--keys", default="")
    ap.add_argument("--iterations", type=int, default=256000)
    args = ap.parse_args()

    phrase = args.passphrase
    if not phrase and args.keys:
        data = json.load(open(args.keys, encoding="utf-8-sig"))
        phrase = next(iter(data.values()))["key"]
    if not re.fullmatch(r"[0-9a-fA-F]{64}", phrase or ""):
        print("need a 64-hex passphrase (--passphrase or --keys)", file=sys.stderr)
        return 2

    os.makedirs(args.out, exist_ok=True)
    tmp = os.path.join(args.out, ".head_image.plain.db")
    pages = decrypt_to_file(args.db, tmp, phrase)
    print(f"decrypted {pages} pages -> {tmp}")

    con = sqlite3.connect(tmp)
    rows = con.execute("select username, md5, image_buffer, update_time from head_image").fetchall()
    con.close()

    written = {}
    for username, md5, blob, _ts in rows:
        if not blob:
            continue
        ext = guess_ext(bytes(blob[:8]))
        path = os.path.join(args.out, f"{username}.{ext}")
        open(path, "wb").write(blob)
        written[username] = {"file": os.path.basename(path), "md5": md5, "ext": ext}
    json.dump(written, open(os.path.join(args.out, "index.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"avatars: {len(written)} -> {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
