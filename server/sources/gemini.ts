// Google Gemini（生成AI の Web API）: 推薦の理由を、DJ が次の曲を紹介するような短い文章にまとめる。
// Google Gemini (Web API) を使う、任意の資源（キーがなくてもアプリは動く）。
// 事実は渡したデータだけに限る（ハルシネーションを避けるため、プロンプトで禁止している）。
// キー: https://aistudio.google.com/apikey （無料枠あり）。.env に GEMINI_API_KEY=… と書く。

import { cached, fetchJson } from "../cache";

const BASE = "https://generativelanguage.googleapis.com/v1beta";
export const geminiEnabled = () => !!process.env.GEMINI_API_KEY;

let modelName: string | undefined;

/** モデル名は変わることがあるので、使えるモデルの一覧から flash 系を選ぶ（GEMINI_MODEL で固定もできる） */
async function pickModel(): Promise<string> {
  if (process.env.GEMINI_MODEL) return process.env.GEMINI_MODEL;
  if (modelName) return modelName;
  const json = await fetchJson<any>(`${BASE}/models?pageSize=100&key=${process.env.GEMINI_API_KEY}`);
  const names: string[] = (json.models ?? [])
    .filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
    .map((m: any) => String(m.name).replace(/^models\//, ""))
    .filter((n: string) => /^gemini-[\d.]+-flash$/.test(n)); // 「-lite」「-image」「-preview」などは除く
  names.sort((a, b) => parseFloat(b.split("-")[1]) - parseFloat(a.split("-")[1]));
  modelName = names[0] ?? "gemini-flash-latest";
  return modelName;
}

export interface ExplainInput {
  seed: { title: string; artist: string; tags?: string[]; genres?: string[] };
  next: { title: string; artist: string; tags?: string[]; genres?: string[] };
  mode: string;
  score: number;
  reasons: string[];
  mix?: string; // BPM・キーの相性（わかるときだけ）
}

export function explain(input: ExplainInput): Promise<string> {
  return cached(`gemini:${JSON.stringify(input)}`, async () => {
    const prompt = [
      "あなたは音楽に詳しい DJ です。次のデータだけを根拠に、「いまの曲」から「次の曲」へつなぐ理由を、日本語で2〜3文、親しみやすい口調で説明してください。",
      "データにないこと（歌詞、発売年、人気の数字、受賞歴など）は、推測も含めて書かないでください。",
      "",
      `いまの曲: ${input.seed.artist} - ${input.seed.title}（タグ: ${(input.seed.tags ?? []).join("、") || "不明"}／ジャンル: ${(input.seed.genres ?? []).join("、") || "不明"}）`,
      `次の曲: ${input.next.artist} - ${input.next.title}（タグ: ${(input.next.tags ?? []).join("、") || "不明"}／ジャンル: ${(input.next.genres ?? []).join("、") || "不明"}）`,
      `推薦方式: ${input.mode}、スコア: ${input.score}点`,
      `システムが挙げた理由:\n${input.reasons.map((r) => `- ${r}`).join("\n")}`,
      input.mix ? `ミックスの相性: ${input.mix}` : "",
    ].filter(Boolean).join("\n");
    const model = await pickModel();
    const json = await fetchJson<any>(`${BASE}/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 400 },
      }),
    }, 20000);
    const text = (json.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim();
    if (!text) throw new Error(`Gemini から文章が返りませんでした（${json.promptFeedback?.blockReason ?? "理由不明"}）`);
    return text;
  }, 7 * 24 * 60 * 60 * 1000);
}
