import * as fs from "fs/promises";
import process, { type ChildProcess, spawn } from "process";
import { parseInlineMarkdown, parseMarkdown, type MarkdownInline } from "ranlexer/markdown";
import { detectPlatform, findJsRuntime, spawnJsRuntime } from "./platform";
import { maskSecretsForCloud } from "./secret-mask";

export type SpeechLang = "auto" | "zh" | "en" | "ja" | "ko";

function stripUrlsAndCollapseWhitespace(text: string): string {
  let out = "";
  let i = 0;
  let prevSpace = true;
  while (i < text.length) {
    if (
      (text.startsWith("http://", i) || text.startsWith("https://", i)) &&
      (i === 0 || text.charCodeAt(i - 1) <= 32)
    ) {
      while (i < text.length && text.charCodeAt(i) > 32) i++;
      continue;
    }
    const ch = text.charCodeAt(i);
    if (ch <= 32) {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
    } else {
      out += text[i];
      prevSpace = false;
    }
    i++;
  }
  return out.trim();
}

function inlinesToPlainText(inlines: MarkdownInline[]): string {
  return inlines.map((n) => n.text).join("");
}

/**
 * Detects the dominant spoken language of a reply (`zh`, `ja`, `ko`, `en`)
 * so native OS TTS automatically selects the matching neural voice.
 */
export function detectSpeechLanguage(text: string): "zh" | "ja" | "ko" | "en" {
  let cjk = 0;
  let kana = 0;
  let hangul = 0;
  let latin = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) kana++;
    else if (code >= 0xac00 && code <= 0xd7af) hangul++;
    else if (code >= 0x4e00 && code <= 0x9fff) cjk++;
    else if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) latin++;
  }
  if (kana >= 3) return "ja";
  if (hangul >= 3) return "ko";
  if (cjk >= 4 && cjk * 2 >= latin) return "zh";
  return "en";
}

/**
 * Cleans Markdown formatting, fenced code blocks, raw URLs, and table pipes using
 * `ranlexer/markdown` AST parsing (zero regex) so spoken Read-Aloud sounds natural.
 */
export function cleanTextForSpeech(markdown: string, lang?: "zh" | "ja" | "ko" | "en"): string {
  const detected = lang ?? detectSpeechLanguage(markdown);
  const codePlaceholder =
    detected === "zh" ? "（此处为一段代码）" : detected === "ja" ? "（コードブロック）" : " (code block) ";

  const blocks = parseMarkdown(markdown);
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "code":
        parts.push(codePlaceholder);
        break;
      case "heading":
      case "paragraph":
      case "blockquote":
        parts.push(inlinesToPlainText(block.inlines));
        break;
      case "list":
        for (const item of block.items) {
          parts.push(inlinesToPlainText(parseInlineMarkdown(item)));
        }
        break;
      case "table":
        parts.push(block.headers.map((h) => inlinesToPlainText(parseInlineMarkdown(h))).join(" "));
        for (const row of block.rows) {
          parts.push(row.map((c) => inlinesToPlainText(parseInlineMarkdown(c))).join(" "));
        }
        break;
      case "math":
        parts.push(block.content);
        break;
      case "hr":
        break;
    }
  }
  return stripUrlsAndCollapseWhitespace(parts.join(" ")).slice(0, 6000);
}

const MACOS_DEFAULT_VOICES: Record<"zh" | "ja" | "ko" | "en", string> = {
  zh: "Tingting",
  ja: "Kyoko",
  ko: "Yuna",
  en: "Samantha",
};

const NEURAL_VOICES: Record<"zh" | "ja" | "ko" | "en", { voice: string; xmlLang: string }> = {
  zh: { voice: "zh-CN-XiaoxiaoNeural", xmlLang: "zh-CN" },
  en: { voice: "en-US-AriaNeural", xmlLang: "en-US" },
  ja: { voice: "ja-JP-NanamiNeural", xmlLang: "ja-JP" },
  ko: { voice: "ko-KR-SunHiNeural", xmlLang: "ko-KR" },
};

let cloudVoiceEnabled = false;

/**
 * Opts in to Microsoft's online neural voices (macOS only). Off by default:
 * while on, the reply text is sent to `speech.platform.bing.com`.
 */
export function setCloudVoiceEnabled(enabled: boolean): void {
  cloudVoiceEnabled = enabled;
}

let activeSpeaker: ChildProcess | null = null;
const activeSynthesizers = new Set<ChildProcess>();
let speakingActive = false;
let speakGeneration = 0;

function escapeXml(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&apos;";
    else out += ch;
  }
  return out;
}

/** Runs after a line that sets `ARGS` to the voice, its language, the text file and the sound file. */
const NEURAL_TTS_SCRIPT = `
import fs from "node:fs";
import crypto from "node:crypto";
const [voice,xmlLang,textPath,outPath]=ARGS;
const text=fs.readFileSync(textPath,"utf8");
const TOKEN="6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_COPY="Copyright (C) Microsoft Corporation. All rights reserved.";
const SW1={w:0xEF0569FB,s:0x76F50F34,p:0xC3EFEA97},SW2={w:0xC31713DB,s:0x1881CE3C,p:0x35BD1EC9};
const MX1=[0xCF98B111,0x87085B9F,0x12CEB96D,0x257E1D83],MX2=[0xA27416F5,0xD38396FF,0x7C932B89,0xBFA49F69];
const sh=v=>((v<<16)|(v>>>16))>>>0;
const st=(w,k,m)=>{const s=Math.imul(w,k)+Math.imul(sh(w),m.w);const p=Math.imul(sh(s),m.s)>>>0;return(Math.imul(sh(p),m.p)+p)>>>0;};
const sm=(v,ms)=>{for(const m of ms)v=Math.imul(sh(v),m)>>>0;return v;};
function secMsGec(){
  let ticks=Math.floor(Date.now()/1000)+11644473600;ticks-=ticks%300;
  const msg=Buffer.from(EDGE_COPY+ticks+"0000000"+TOKEN,"utf8");
  const digest=crypto.createHash("sha256").update(msg).digest();
  const k1=(digest.readUInt32LE(0)|1)>>>0,k2=(digest.readUInt32LE(4)|1)>>>0;
  const pad=Buffer.alloc(Math.ceil(msg.length/8)*8);msg.copy(pad);
  let swapSum=0,lastSwap=0,mix=0,mixSum=0;
  for(let o=0;o<pad.length;o+=8){
    const w1=pad.readUInt32LE(o),w2=pad.readUInt32LE(o+4);
    const s1=st(w1,k1,SW1);lastSwap=st(w2,k2,SW2);
    swapSum=(swapSum+s1+lastSwap)>>>0;
    mix=sm(Math.imul(mix+w1,k1),MX1);mixSum=(mixSum+mix)>>>0;
    mix=sm(Math.imul(mix+w2,k2),MX2);mixSum=(mixSum+mix)>>>0;
  }
  const c=Buffer.alloc(8);c.writeUInt32LE((lastSwap^mix)>>>0,0);c.writeUInt32LE((swapSum^mixSum)>>>0,4);
  return c.toString("hex").toUpperCase()+"-"+digest.toString("hex").toUpperCase();
}
const reqId=crypto.randomUUID().replace(/-/g,"");
const url="wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken="+TOKEN+"&Sec-MS-GEC="+secMsGec()+"&Sec-MS-GEC-Version=2-143.0.3650.96&ConnectionId="+reqId;
const ws=new WebSocket(url,{headers:{"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0","Origin":"chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"}});
ws.binaryType="arraybuffer";
const chunks=[];
let done=false;
const timer=setTimeout(()=>{try{ws.close();}catch{}process.exit(1);},12000);
ws.onopen=()=>{
  ws.send('Content-Type:application/json; charset=utf-8\\r\\nPath:speech.config\\r\\n\\r\\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
  ws.send('X-RequestId:'+reqId+'\\r\\nContent-Type:application/ssml+xml\\r\\nPath:ssml\\r\\n\\r\\n<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="'+xmlLang+'"><voice name="'+voice+'">'+text+'</voice></speak>');
};
ws.onmessage=async(ev)=>{
  try{
    if(typeof ev.data==="string"){
      if(ev.data.includes("Path:turn.end")){
        done=true;
        clearTimeout(timer);
        if(!chunks.length)process.exit(1);
        fs.writeFileSync(outPath,Buffer.concat(chunks));
        ws.close();
        process.exit(0);
      }
    }else{
      const d=ev.data;
      const buf=Buffer.isBuffer(d)?d:d instanceof ArrayBuffer?Buffer.from(d):ArrayBuffer.isView(d)?Buffer.from(d.buffer,d.byteOffset,d.byteLength):Buffer.from(await d.arrayBuffer());
      const idx=buf.indexOf(Buffer.from("Path:audio\\r\\n"));
      if(idx!==-1)chunks.push(buf.subarray(idx+12));
    }
  }catch{
    clearTimeout(timer);
    process.exit(1);
  }
};
ws.onerror=()=>{if(!done){clearTimeout(timer);process.exit(1);}};
ws.onclose=()=>{if(!done){clearTimeout(timer);process.exit(1);}};
`.trim();

export function stopSpeaking(): void {
  speakGeneration++;
  speakingActive = false;
  for (const synth of activeSynthesizers) {
    try {
      synth.kill();
    } catch {
      // ignore
    }
  }
  activeSynthesizers.clear();
  if (!activeSpeaker) return;
  const proc = activeSpeaker;
  activeSpeaker = null;
  try {
    proc.kill();
  } catch {
    // ignore
  }
}

export function isSpeaking(): boolean {
  return speakingActive || activeSpeaker !== null || activeSynthesizers.size > 0;
}

function speakWithOsNativeFallback(
  clean: string,
  detected: "zh" | "ja" | "ko" | "en",
  gen: number,
  onEnd?: () => void,
): void {
  if (gen !== speakGeneration) return;
  const plat = detectPlatform();
  try {
    let child: ChildProcess;
    if (plat === "macos") {
      const voice = MACOS_DEFAULT_VOICES[detected];
      child = spawn("/usr/bin/say", ["-v", voice, "--", clean], { lines: true });
    } else if (plat === "windows") {
      child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "[Console]::InputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; $t = [Console]::In.ReadToEnd(); if ($t) { $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak($t) }",
        ],
        { lines: true, stdin: "pipe" },
      );
      try {
        child.write(`${clean}\n`);
        child.end();
      } catch {
        // ignore if stdin closed early
      }
    } else {
      child = spawn("spd-say", ["-l", detected, "--", clean], { lines: true });
    }
    activeSpeaker = child;
    child.on("exit", () => {
      if (activeSpeaker === child) {
        activeSpeaker = null;
        if (gen === speakGeneration) speakingActive = false;
        onEnd?.();
      }
    });
  } catch {
    activeSpeaker = null;
    if (gen === speakGeneration) speakingActive = false;
    onEnd?.();
  }
}

function splitAfterDelimiters(text: string, delimiters: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (delimiters.includes(text[i])) {
      const part = text.slice(start, i + 1).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * Splits cleaned speech text into natural chunks with an ultra-short first
 * chunk (<= 48 chars) so Neural TTS begins speaking in ~250-350ms while
 * subsequent chunks prefetch in parallel.
 */
export function splitSpeechSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const rawSentences = splitAfterDelimiters(trimmed, "。！？.!?\n");

  const chunks: string[] = [];
  for (let i = 0; i < rawSentences.length; i++) {
    const s = rawSentences[i];
    if (chunks.length === 0) {
      // Keep first chunk ultra-short for ~300ms time-to-first-audio
      if (s.length <= 48) {
        chunks.push(s);
      } else {
        const sub = splitAfterDelimiters(s, "，,；;：:");
        let first = "";
        let rest = "";
        for (const part of sub) {
          if (!rest && (first.length === 0 || first.length + part.length <= 48)) {
            first += part;
          } else {
            rest += part;
          }
        }
        chunks.push(first.trim() || s.slice(0, 48));
        if (rest.trim()) chunks.push(rest.trim());
      }
      continue;
    }

    const last = chunks[chunks.length - 1];
    if (chunks.length > 1 && last.length + s.length <= 160) {
      chunks[chunks.length - 1] = `${last} ${s}`.trim();
    } else {
      chunks.push(s);
    }
  }
  return chunks.slice(0, 24);
}

/**
 * Text chunks as sent to the online voice, with secrets masked. Masking runs
 * before cleaning, which may cut a secret in two, and before splitting.
 */
export function prepareCloudSpeechChunks(rawMarkdown: string, lang: "zh" | "ja" | "ko" | "en"): string[] {
  const masked = cleanTextForSpeech(maskSecretsForCloud(rawMarkdown).text, lang);
  return splitSpeechSentences(maskSecretsForCloud(masked).text);
}

async function synthesizeNeuralChunk(
  meta: { voice: string; xmlLang: string },
  chunkText: string,
  dir: string,
  tag: string,
  gen: number,
): Promise<string | null> {
  if (gen !== speakGeneration) return null;
  const textPath = `${dir}/tts-${tag}.txt`;
  const mp3Path = `${dir}/tts-${tag}.mp3`;
  await fs.writeFile(textPath, escapeXml(chunkText));
  const args = JSON.stringify([meta.voice, meta.xmlLang, textPath, mp3Path]);
  const child = await spawnJsRuntime(`const ARGS=${args};\n${NEURAL_TTS_SCRIPT}`).catch(() => null);
  if (child && gen !== speakGeneration) {
    try {
      child.kill();
    } catch {
      // ignore already exited
    }
    await fs.unlink(textPath).catch(() => undefined);
    await fs.unlink(mp3Path).catch(() => undefined);
    return null;
  }
  if (child) activeSynthesizers.add(child);
  // The script ends itself after 12 seconds
  const code = await new Promise<number | null>((resolve) => {
    if (child) {
      child.on("exit", (res) => {
        activeSynthesizers.delete(child);
        resolve(res.code ?? null);
      });
    } else {
      resolve(null);
    }
  });
  await fs.unlink(textPath).catch(() => undefined);
  if (gen !== speakGeneration || code !== 0 || !(await fs.exists(mp3Path).catch(() => false))) {
    await fs.unlink(mp3Path).catch(() => undefined);
    return null;
  }
  return mp3Path;
}

function playMp3Once(mp3Path: string, gen: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (gen !== speakGeneration) {
      void fs.unlink(mp3Path).catch(() => undefined);
      resolve(false);
      return;
    }
    try {
      const player = spawn("/usr/bin/afplay", [mp3Path], { lines: true });
      activeSpeaker = player;
      player.on("exit", () => {
        void fs.unlink(mp3Path).catch(() => undefined);
        if (activeSpeaker === player) activeSpeaker = null;
        resolve(gen === speakGeneration);
      });
    } catch {
      void fs.unlink(mp3Path).catch(() => undefined);
      resolve(false);
    }
  });
}

/**
 * Speaks a reply aloud with the operating system's voice. When the user enabled
 * the online voice, macOS uses a sentence-streaming Neural TTS pipeline instead
 * (`XiaoxiaoNeural` / `AriaNeural` / `NanamiNeural` / `SunHiNeural` via
 * zero-dependency WebSocket + `/usr/bin/afplay`). Sentence #1 plays in
 * ~250-350ms while Sentence #2 prefetches in parallel for 0ms gaps.
 */
export function speakText(
  rawMarkdown: string,
  opts?: { lang?: SpeechLang; onEnd?: () => void },
): boolean {
  stopSpeaking();
  const gen = speakGeneration;
  const detected =
    opts?.lang && opts.lang !== "auto" ? opts.lang : detectSpeechLanguage(rawMarkdown);
  if (!cloudVoiceEnabled || detectPlatform() !== "macos") {
    const clean = cleanTextForSpeech(rawMarkdown, detected);
    if (!clean) {
      opts?.onEnd?.();
      return false;
    }
    speakingActive = true;
    speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
    return true;
  }

  // Mask and clean once for cloud TTS instead of parsing Markdown twice
  const maskedClean = cleanTextForSpeech(maskSecretsForCloud(rawMarkdown).text, detected);
  const chunks = splitSpeechSentences(maskSecretsForCloud(maskedClean).text);
  if (chunks.length === 0) {
    opts?.onEnd?.();
    return false;
  }
  const clean = maskedClean;
  speakingActive = true;
  void (async () => {
    try {
      const runtimeBin = await findJsRuntime();
      // Node's global WHATWG WebSocket rejects `{ headers }` as a second argument; only Bun supports it.
      if (chunks.length === 0 || !runtimeBin || !/(^|[\\/])bun(\.exe)?$/i.test(runtimeBin)) {
        speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
        return;
      }
      const rand = new Uint8Array(8);
      crypto.getRandomValues(rand);
      const stamp = Array.from(rand, (b) => b.toString(16).padStart(2, "0")).join("");
      const isEphemeralDir = !process.dataDir;
      const dir = process.dataDir ? `${process.dataDir}/voice` : `/tmp/stoa-voice-${stamp}`;
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const meta = NEURAL_VOICES[detected];

      try {
        // Kick off Chunk 0 immediately; prefetch Chunk i+1 while Chunk i plays
        let nextPromise: Promise<string | null> | null = synthesizeNeuralChunk(
          meta,
          chunks[0],
          dir,
          `${stamp}-0`,
          gen,
        );

        for (let i = 0; i < chunks.length; i++) {
          if (gen !== speakGeneration) {
            const orphan = await nextPromise;
            if (orphan) void fs.unlink(orphan).catch(() => undefined);
            return;
          }
          const currentMp3 = await nextPromise;
          if (gen !== speakGeneration) {
            if (currentMp3) void fs.unlink(currentMp3).catch(() => undefined);
            return;
          }
          if (!currentMp3) {
            if (i === 0) {
              speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
              return;
            }
            break;
          }
          nextPromise =
            i + 1 < chunks.length
              ? synthesizeNeuralChunk(meta, chunks[i + 1], dir, `${stamp}-${i + 1}`, gen)
              : null;

          const continued = await playMp3Once(currentMp3, gen);
          if (!continued) {
            if (nextPromise) {
              const orphan = await nextPromise;
              if (orphan) void fs.unlink(orphan).catch(() => undefined);
            }
            if (gen === speakGeneration) {
              if (i === 0) {
                speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
              } else {
                speakingActive = false;
                opts?.onEnd?.();
              }
            }
            return;
          }
        }

        if (gen === speakGeneration) {
          speakingActive = false;
          opts?.onEnd?.();
        }
      } finally {
        if (isEphemeralDir) {
          const leftover = await fs.readdir(dir).catch((): string[] => []);
          await Promise.all(leftover.map((f) => fs.unlink(`${dir}/${f}`).catch(() => undefined)));
          await fs.rmdir(dir).catch(() => undefined);
        }
      }
    } catch {
      speakWithOsNativeFallback(clean, detected, gen, opts?.onEnd);
    }
  })();

  return true;
}
