import { Image, token } from "nsh";
import arrowUp from "../../assets/icons/arrow-up.svg";
import bell from "../../assets/icons/bell.svg";
import bookOpen from "../../assets/icons/book-open.svg";
import chevronDown from "../../assets/icons/chevron-down.svg";
import chevronLeft from "../../assets/icons/chevron-left.svg";
import chevronRight from "../../assets/icons/chevron-right.svg";
import clock from "../../assets/icons/clock.svg";
import copy from "../../assets/icons/copy.svg";
import cpu from "../../assets/icons/cpu.svg";
import download from "../../assets/icons/download.svg";
import folder from "../../assets/icons/folder.svg";
import gitBranch from "../../assets/icons/git-branch.svg";
import image from "../../assets/icons/image.svg";
import lock from "../../assets/icons/lock.svg";
import menu from "../../assets/icons/menu.svg";
import mic from "../../assets/icons/mic.svg";
import monitor from "../../assets/icons/monitor.svg";
import panelLeft from "../../assets/icons/panel-left.svg";
import paperclip from "../../assets/icons/paperclip.svg";
import penLine from "../../assets/icons/pen-line.svg";
import pin from "../../assets/icons/pin.svg";
import plug from "../../assets/icons/plug.svg";
import plus from "../../assets/icons/plus.svg";
import quote from "../../assets/icons/quote.svg";
import rotateCcw from "../../assets/icons/rotate-ccw.svg";
import search from "../../assets/icons/search.svg";
import settings from "../../assets/icons/settings.svg";
import share from "../../assets/icons/share.svg";
import shield from "../../assets/icons/shield.svg";
import sliders from "../../assets/icons/sliders.svg";
import sparkles from "../../assets/icons/sparkles.svg";
import square from "../../assets/icons/square.svg";
import terminal from "../../assets/icons/terminal.svg";
import volume2 from "../../assets/icons/volume-2.svg";
import zap from "../../assets/icons/zap.svg";

const ICON_MAP = {
  "panel-left": panelLeft,
  menu,
  monitor,
  plus,
  settings,
  cpu,
  folder,
  plug,
  sliders,
  sparkles,
  paperclip,
  image,
  mic,
  "arrow-up": arrowUp,
  bell,
  square,
  "chevron-down": chevronDown,
  "chevron-left": chevronLeft,
  "chevron-right": chevronRight,
  clock,
  copy,
  download,
  lock,
  share,
  shield,
  "volume-2": volume2,
  zap,
  "rotate-ccw": rotateCcw,
  search,
  "git-branch": gitBranch,
  "pen-line": penLine,
  pin,
  quote,
  terminal,
  "book-open": bookOpen,
} as const;

export type IconName = keyof typeof ICON_MAP;
export type IconTone =
  | "foreground"
  | "muted"
  | "primary-foreground"
  | "destructive"
  | "destructive-foreground"
  | "accent"
  | "accent-foreground";

/**
 * Monochrome Lucide icon component that reactively tracks `props.name`,
 * `props.size`, and `props.tone` against the active ranui Light/Dark tokens.
 */
export function Icon(props: { name: IconName; size?: number; tone?: IconTone }) {
  const color = () => {
    const tone = props.tone ?? "muted";
    if (tone === "foreground") return String(token("foreground"));
    if (tone === "primary-foreground") return String(token("primary-foreground"));
    if (tone === "destructive") return String(token("destructive"));
    if (tone === "destructive-foreground") return String(token("destructive-foreground"));
    if (tone === "accent") return String(token("accent"));
    if (tone === "accent-foreground") return String(token("accent-foreground"));
    return String(token("muted-foreground"));
  };

  return (
    <Image
      src={ICON_MAP[props.name]}
      style={{
        width: props.size ?? 15,
        height: props.size ?? 15,
        tintColor: color(),
      }}
    />
  );
}
