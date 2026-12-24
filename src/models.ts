export interface ModelSpec {
  id: string;
  name: string;
  quant: string;
  sizeLabel: string;
  rssGb: number;
  hfRepo: string;
  hfFileHint: string;
  defaultPresetId: string;
  description: string;
}

export const MODELS: ModelSpec[] = [
  {
    id: "qwen3.5-9b",
    name: "Qwen3.5-9B",
    quant: "Q6_K",
    sizeLabel: "6.9 GB",
    rssGb: 6.9,
    hfRepo: "HauhauCS/Qwen3.5-9B-Uncensored-HauhauCS-Aggressive",
    hfFileHint: "Qwen3.5-9B-Uncensored-HauhauCS-Aggressive-Q6_K.gguf",
    defaultPresetId: "fast-9b",
    description: "Daily driver · natural Chinese · 52 tok/s N-gram",
  },
  {
    id: "gemma4-12b",
    name: "Gemma4-12B-QAT",
    quant: "Q4_K_M",
    sizeLabel: "8.8 GB",
    rssGb: 8.8,
    hfRepo: "HauhauCS/Gemma4-12B-QAT-Uncensored-HauhauCS-Balanced",
    hfFileHint: "Gemma4-12B-QAT-Uncensored-HauhauCS-Balanced-Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "Hard debugging & math · fixes race bugs",
  },
  {
    id: "gemma4-e4b",
    name: "Gemma4-E4B",
    quant: "Q6_K",
    sizeLabel: "4.4 GB",
    rssGb: 4.4,
    hfRepo: "llmfan46/gemma-4-E4B-it-ultra-uncensored-heretic-GGUF",
    hfFileHint: "Q6_K.gguf",
    defaultPresetId: "vision-4b",
    description: "Fast 31 tok/s · 2.7s offline vision & doc triage",
  },
];
