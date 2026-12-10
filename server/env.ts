// .env の読み込みと、読めなかったときの診断。
// APIキーが読み込めない原因は、ほとんど次のどれかです。
//   ・キーを .env.example に書いた（.env.example は読み込まれません。.env が必要）
//   ・.env が「.env.txt」になっている（Windows では拡張子が隠れて気づきにくい）
//   ・.env の場所が違う（package.json と同じフォルダに置く）
//   ・書き換えたあと、サーバーを再起動していない
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const KEY_NAMES = ["LASTFM_API_KEY", "YOUTUBE_API_KEY", "SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET"] as const;

export interface EnvReport { file: string; exists: boolean; missing: string[]; hint: string }

function readText(file: string): string {
  const buf = fs.readFileSync(file);
  const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString("utf16le") : buf.toString("utf8"); // メモ帳のUTF-16にも対応
  return text.replace(/^﻿/, "");
}

function hasKeys(file: string): boolean {
  try {
    const parsed = dotenv.parse(readText(file));
    return KEY_NAMES.some((k) => (parsed[k] ?? "").trim() !== "");
  } catch { return false; }
}

export function loadEnv(): EnvReport {
  const file = path.join(root, ".env");
  const exists = fs.existsSync(file);
  if (exists) {
    for (const [k, v] of Object.entries(dotenv.parse(readText(file)))) {
      const value = String(v).replace(/[​-‍﻿]/g, "").trim(); // 見えない文字や空白を除く
      if (value) process.env[k] = value;
    }
  }
  const missing = KEY_NAMES.filter((k) => !(process.env[k] ?? "").trim());
  let hint = "";
  if (!exists) {
    if (fs.existsSync(path.join(root, ".env.txt"))) hint = "「.env.txt」というファイルがあります。拡張子の .txt を外して「.env」にしてください。";
    else if (hasKeys(path.join(root, ".env.example"))) hint = ".env.example に書いたキーは読み込まれません。ファイルを「.env」という名前でコピーしてください（PowerShell: Copy-Item .env.example .env）。";
    else hint = ".env がありません。.env.example を「.env」という名前でコピーして、キーを書いてください。";
  } else if (missing.length === KEY_NAMES.length) {
    hint = ".env はありますが、キーがすべて空です。「LASTFM_API_KEY=」のあとにキーを貼り、保存して、サーバーを再起動してください。";
  } else if (missing.length) {
    hint = `未設定のキー: ${missing.join(", ")}。.env を確認して、保存後にサーバーを再起動してください。`;
  }
  return { file, exists, missing: [...missing], hint };
}
