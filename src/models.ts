export interface ModelSpec {
  id: string;
  name: string;
  quant: string;
  sizeLabel: string;
  rssGb: number;
  isMoe?: boolean;
  draftHfRepo?: string;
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
    draftHfRepo: "Qwen/Qwen3-0.6B-GGUF:Q8_0",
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
  {
    id: "ministral-3-14b",
    name: "Ministral-3-14B",
    quant: "Q4_K_M",
    sizeLabel: "8.9 GB",
    rssGb: 8.9,
    hfRepo: "unsloth/Ministral-3-14B-Instruct-GGUF",
    hfFileHint: "Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "16 GB specialist · crisp code & reasoning",
  },
  {
    id: "devstral-small-24b",
    name: "Devstral-24B",
    quant: "Q4_K_M",
    sizeLabel: "14.3 GB",
    rssGb: 14.3,
    hfRepo: "unsloth/Devstral-Small-24B-Instruct-GGUF",
    hfFileHint: "Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "32 GB SWE Coding Agent specialist · multi-file diffs",
  },
  {
    id: "gemma4-26b-moe",
    name: "Gemma4-26B-A4B",
    quant: "Q4_K_M",
    sizeLabel: "16.2 GB",
    rssGb: 16.2,
    isMoe: true,
    hfRepo: "unsloth/gemma-4-26B-A4B-it-GGUF",
    hfFileHint: "Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "32 GB+ Sparse MoE · 4B active · auto --cpu-moe",
  },
  {
    id: "qwen3.5-35b-moe",
    name: "Qwen3.5-35B-A3B",
    quant: "Q4_K_M",
    sizeLabel: "20.5 GB",
    rssGb: 20.5,
    isMoe: true,
    hfRepo: "unsloth/Qwen3.5-35B-A3B-GGUF",
    hfFileHint: "Q4_K_M.gguf",
    defaultPresetId: "fast-9b",
    description: "32–48 GB Sparse MoE · 3B active · 50–100 tok/s",
  },
];
