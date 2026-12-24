export interface ModelSpec {
  id: string;
  name: string;
  quant: string;
  sizeLabel: string;
  rssGb: number;
  isMoe?: boolean;
  isCustom?: boolean;
  localPath?: string;
  draftHfRepo?: string;
  hfRepo: string;
  hfFileHint: string;
  defaultPresetId: string;
  description: string;
  descZh?: string;
}

export function createCustomModelSpec(filePath: string, sizeBytes: number): ModelSpec {
  const fileName = filePath.split(/[/\\]/).pop() ?? "custom.gguf";
  const baseName = fileName.replace(/\.gguf$/i, "");
  const quantMatch = baseName.match(/(Q\d_[A-Z0-9_]+|IQ\d_[A-Z0-9_]+|F16|BF16|MXFP4|NVFP4)/i);
  const quant = quantMatch ? quantMatch[1].toUpperCase() : "GGUF";
  const gb = Math.max(0.1, Number((sizeBytes / 1024 ** 3).toFixed(1)));
  const cleanName = baseName.replace(/[-_.]?(Q\d_[A-Z0-9_]+|IQ\d_[A-Z0-9_]+|F16|BF16)$/i, "").slice(0, 32) || baseName.slice(0, 32);
  const id = `custom-${baseName.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 36)}`;
  return {
    id,
    name: cleanName,
    quant,
    sizeLabel: `${gb} GB`,
    rssGb: gb,
    isCustom: true,
    localPath: filePath,
    hfRepo: "local/custom",
    hfFileHint: fileName,
    defaultPresetId: "fast-9b",
    description: `Imported local GGUF · ${fileName}`,
    descZh: `已导入本地 GGUF · ${fileName}`,
  };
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
    descZh: "日常主力 · 中文自然流畅 · N-gram 加速",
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
    descZh: "复杂推理与代码排错 · 逻辑严谨",
  },
  {
    id: "gemma4-e4b",
    name: "Gemma4-E4B",
    quant: "Q6_K",
    sizeLabel: "4.4 GB",
    rssGb: 4.4,
    hfRepo: "llmfan46/gemma-4-E4B-it-ultra-uncensored-heretic-GGUF",
    hfFileHint: "gemma-4-E4B-it-Q6_K.gguf",
    defaultPresetId: "vision-4b",
    description: "Fast 31 tok/s · 2.7s offline vision & doc triage",
    descZh: "轻量极速 · 离线识图与文档速读",
  },
  {
    id: "ministral-3-14b",
    name: "Ministral-3-14B",
    quant: "Q4_K_M",
    sizeLabel: "8.9 GB",
    rssGb: 8.9,
    hfRepo: "unsloth/Ministral-3-14B-Instruct-GGUF",
    hfFileHint: "Ministral-3-14B-Instruct-Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "16 GB specialist · crisp code & reasoning",
    descZh: "16 GB 进阶首选 · 编程与推理均衡",
  },
  {
    id: "devstral-small-24b",
    name: "Devstral-24B",
    quant: "Q4_K_M",
    sizeLabel: "14.3 GB",
    rssGb: 14.3,
    hfRepo: "unsloth/Devstral-Small-24B-Instruct-GGUF",
    hfFileHint: "Devstral-Small-24B-Instruct-Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "32 GB SWE Coding Agent specialist · multi-file diffs",
    descZh: "32 GB 工程编程专精 · 多文件重构",
  },
  {
    id: "gemma4-26b-moe",
    name: "Gemma4-26B-A4B",
    quant: "Q4_K_M",
    sizeLabel: "16.2 GB",
    rssGb: 16.2,
    isMoe: true,
    hfRepo: "unsloth/gemma-4-26B-A4B-it-GGUF",
    hfFileHint: "gemma-4-26B-A4B-it-Q4_K_M.gguf",
    defaultPresetId: "logic-12b",
    description: "32 GB+ Sparse MoE · 4B active · auto --cpu-moe",
    descZh: "32 GB+ 稀疏 MoE · 4B 激活 · 自动 CPU 分流",
  },
  {
    id: "qwen3.5-35b-moe",
    name: "Qwen3.5-35B-A3B",
    quant: "Q4_K_M",
    sizeLabel: "20.5 GB",
    rssGb: 20.5,
    isMoe: true,
    hfRepo: "unsloth/Qwen3.5-35B-A3B-GGUF",
    hfFileHint: "Qwen3.5-35B-A3B-Q4_K_M.gguf",
    defaultPresetId: "fast-9b",
    description: "32–48 GB Sparse MoE · 3B active · 50–100 tok/s",
    descZh: "32–48 GB 稀疏 MoE · 3B 激活 · 极速生成",
  },
];
