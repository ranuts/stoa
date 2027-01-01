import { describe, expect, test } from "bun:test";
import { renderComposerHtml, renderFeedHtml } from "./web-views";
import type { WebSettings, WebThread } from "./web-providers";

const baseSettings: WebSettings = {
  providerId: "openai",
  model: "gpt-5.4",
  providerModels: {},
  keys: {},
  customBaseUrl: "",
  customModel: "",
  systemPrompt: "",
  temperature: null,
  enableThinking: false,
  keyStorage: "session",
};

describe("web-views image dataUrl safety", () => {
  test("renders base64 raster image data URLs and blocks unsafe schemes/SVG", () => {
    const safeImg = "data:image/png;base64,iVBORw0KGgo=";
    const svgImg = "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=";
    const jsUrl = "javascript:alert(1)";

    const composer = renderComposerHtml({
      settings: baseSettings,
      lang: "en",
      draft: "",
      attachments: [
        { id: "1", kind: "image", name: "ok.png", size: 16, dataUrl: safeImg },
        { id: "2", kind: "image", name: "bad.svg", size: 16, dataUrl: svgImg },
        { id: "3", kind: "image", name: "xss.png", size: 16, dataUrl: jsUrl },
      ],
      modelMenuOpen: false,
      isLive: false,
    });
    expect(composer).toContain(`src="${safeImg}"`);
    expect(composer).not.toContain(svgImg);
    expect(composer).not.toContain("javascript:");

    const thread: WebThread = {
      id: "t1",
      title: "Test",
      createdAt: 1,
      updatedAt: 1,
      messages: [
        {
          id: "m1",
          role: "user",
          content: "hi",
          createdAt: 1,
          attachments: [
            { id: "1", kind: "image", name: "ok.png", size: 16, dataUrl: safeImg },
            { id: "2", kind: "image", name: "bad.svg", size: 16, dataUrl: svgImg },
          ],
        },
      ],
    };
    const feed = renderFeedHtml(thread, undefined, "en");
    expect(feed).toContain(`src="${safeImg}"`);
    expect(feed).not.toContain(svgImg);
  });
});
