import { Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import { getMonoFontFamily } from "../theme";

export interface VoiceRecordingBarProps {
  locale: () => Locale;
  wavePhase: () => number;
  elapsedSec: () => number;
  voiceLangLabel: () => string;
  onCycleVoiceLang?: () => void;
  onCancelVoice?: () => void;
  onFinishVoice?: () => void;
}

function formatRecTimer(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function VoiceRecordingBar(props: VoiceRecordingBarProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-row items-center justify-between py-2.5 gap-3">
      <View
        role="button"
        accessibilityLabel={L("voice.cancel")}
        class="w-8 h-8 rounded-full bg-secondary border border-border/60 items-center justify-center hover:bg-muted active:scale-95 transition-all"
        onPress={() => props.onCancelVoice?.()}
      >
        <Text class="text-sm text-muted-foreground">×</Text>
      </View>

      <View class="flex-1 flex-row items-center justify-center gap-4">
        <View class="flex-row items-center gap-2">
          <View
            class="w-2 h-2 rounded-full bg-destructive transition-opacity duration-150"
            style={{
              opacity: props.wavePhase() % 12 < 6 ? 1 : 0.4,
            }}
          />
          <Text
            class="text-xs font-medium text-foreground"
            style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
          >
            {formatRecTimer(props.elapsedSec())}
          </Text>
        </View>

        {/* 20 ultra-fine 2px center-weighted organic waveform bars */}
        <View class="flex-row items-center gap-1 h-7">
          {Array.from({ length: 20 }, (_, idx) => {
            const centerDist = Math.abs(idx - 9.5) / 9.5;
            const envelope = Math.max(0.22, 1 - centerDist * centerDist * 0.78);
            const barHeight = () => {
              const t = props.wavePhase() * 0.42;
              const wave =
                0.5 +
                0.32 * Math.sin(t + idx * 0.58) +
                0.18 * Math.cos(t * 1.65 - idx * 0.92);
              return Math.max(4, Math.round(4 + 22 * envelope * wave));
            };
            return (
              <View
                class="w-0.5 rounded-full bg-foreground/75 transition-all duration-100"
                style={{ height: barHeight() }}
              />
            );
          })}
        </View>

        <If when={Boolean(props.onCycleVoiceLang)}>
          <View
            role="button"
            accessibilityLabel={L("a11y.switchSpeechLang")}
            class="h-7 px-2.5 rounded-full bg-secondary border border-border/60 items-center justify-center hover:bg-muted active:scale-95 transition-all"
            onPress={() => props.onCycleVoiceLang?.()}
          >
            <Text class="text-xs font-medium text-muted-foreground">{props.voiceLangLabel()}</Text>
          </View>
        </If>
      </View>

      <View class="flex-row items-center gap-2">
        <Text class="text-xs text-muted-foreground/70">Esc · ↵</Text>
        <View
          role="button"
          accessibilityLabel={L("voice.done")}
          class="w-8 h-8 rounded-full bg-primary items-center justify-center hover:opacity-90 active:scale-95 transition-all"
          onPress={() => props.onFinishVoice?.()}
        >
          <Text class="text-xs font-medium text-primary-foreground">✓</Text>
        </View>
      </View>
    </View>
  );
}
