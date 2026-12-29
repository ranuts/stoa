import { describe, expect, test } from "bun:test";
import { beautifyLatex, parseContentBlocks, parseInlineRuns } from "./markdown";

const tex = String.raw;

/** Formulas as models write them, and the text a reader gets. */
const FORMULAS: Array<[source: string, shown: string]> = [
  [tex`\text{softmax}\left(\frac{QK^T}{\sqrt{d_k}}\right)V`, "softmax((QK^T)/(√(d_k)))V"],
  [tex`\mathcal{L}(\theta)`, "ℒ(θ)"],
  [tex`\hat{y}_i`, "ŷᵢ"],
  [tex`\sum_{i=1}^{N} x_i`, "∑_(i=1)^N xᵢ"],
  [tex`\bar{x} = \frac{1}{n}\sum_{i=1}^n x_i`, "x̄ = (1)/(n)∑ᵢ₌₁ⁿ xᵢ"],
  [tex`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}`, "∫_0^∞ e^(-x²) dx = (√(π))/(2)"],
  [tex`\lim_{x \to 0} \frac{\sin x}{x} = 1`, "lim_(x → 0) (sin x)/(x) = 1"],
  [tex`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`, "x = (-b ± √(b² - 4ac))/(2a)"],
  [tex`P(A \mid B) = \frac{P(B \mid A)P(A)}{P(B)}`, "P(A | B) = (P(B | A)P(A))/(P(B))"],
  [tex`\nabla_\theta J = \mathbb{E}_{\tau \sim \pi_\theta}\left[R(\tau)\right]`, "∇_θ J = E_(τ ∼ π_θ)[R(τ)]"],
  [tex`\theta_{t+1} = \theta_t - \eta \nabla L(\theta_t)`, "θ_(t+1) = θ_t - η ∇ L(θ_t)"],
  [tex`f(x) = \begin{cases} x & x \ge 0 \\ -x & \text{otherwise} \end{cases}`, "f(x) = { x  x ≥ 0; -x  otherwise }"],
  [tex`A = \begin{pmatrix} a & b \\ c & d \end{pmatrix}`, "A = (a, b; c, d)"],
  [tex`\begin{aligned} a &= b + c \\ &= d \end{aligned}`, "a = b + c\n= d"],
  [tex`\forall x \in \mathbb{R}, \exists y : y > x`, "∀ x ∈ ℝ, ∃ y : y > x"],
  [tex`\|x\|_2 = \sqrt{\sum_{i} x_i^2}`, "‖x‖₂ = √(∑ᵢ xᵢ²)"],
  [tex`\operatorname*{arg\,max}_{\theta} p(x|\theta)`, "arg max_θ p(x|θ)"],
  [tex`\sigma(z) = \frac{1}{1 + e^{-z}}`, "σ(z) = (1)/(1 + e^(-z))"],
  [tex`\vec{F} = m\vec{a}`, "F\u20d7 = ma\u20d7"],
  [tex`\frac{\partial L}{\partial w_{ij}}`, "(∂ L)/(∂ w_ij)"],
  [tex`\mathbf{W}_q x + \mathbf{b}`, "W_q x + b"],
  [tex`e^{i\pi} + 1 = 0`, "e^(iπ) + 1 = 0"],
  [tex`\binom{n}{k}`, "C(n, k)"],
  [tex`\mathcal{N}(\mu, \sigma^2)`, "N(μ, σ²)"],
  [tex`\left\{ x \in \mathbb{Z} \mid x > 0 \right\}`, "{ x ∈ ℤ | x > 0 }"],
  [tex`90^\circ`, "90°"],
  [tex`\left\lfloor \frac{n}{2} \right\rfloor`, "⌊ (n)/(2) ⌋"],
  [tex`\dot{x} = Ax + Bu`, "ẋ = Ax + Bu"],
  [tex`D_{\mathrm{KL}}(P \| Q)`, "D_KL(P ‖ Q)"],
  [tex`\sqrt[3]{x} \neq \sqrt{x}`, "³√(x) ≠ √(x)"],
  [tex`\int_{a}^{b} f(x)\,\mathrm{d}x`, "∫_a^b f(x) dx"],
  [tex`2\sin\theta\cos\theta`, "2 sin θ cos θ"],
];

describe("formulas", () => {
  test("common formulas read as a person would write them", () => {
    expect(FORMULAS.map(([source]) => beautifyLatex(source))).toEqual(FORMULAS.map(([, shown]) => shown));
  });

  test("what is unknown or still being written keeps its content", () => {
    expect(beautifyLatex(tex`\foo{x}+y`)).toBe("foo(x)+y");
    expect(beautifyLatex(tex`\frac{a}{b`)).toBe("(a)/(b)");
    expect(beautifyLatex(tex`\begin{bmatrix}1&0\\0&1`)).toBe("[1, 0; 0, 1]");
    for (const nested of ["{", tex`\hat`, tex`\frac{`, "^"]) {
      expect(beautifyLatex(`${nested.repeat(5000)}x`)).toContain("x");
    }
  });

  test("formulas are read the same in a block, a sentence, a list, a table and bold text", () => {
    const math = tex`\hat{y}_{t} = \mathcal{L}(\theta)`;
    const shown = "ŷ_t = ℒ(θ)";
    expect(parseContentBlocks(`$$\n${math}\n$$`)).toEqual([{ type: "math", content: shown }]);
    expect(parseContentBlocks(`$$${math}$$`)).toEqual([{ type: "math", content: shown }]);
    expect(parseContentBlocks(`$$\n${math}`)).toEqual([{ type: "math", content: shown }]);
    const run = { type: "math", text: shown };
    const [text, list] = parseContentBlocks(`So $${math}$ holds.\n\n- $${math}$`);
    expect(text.type === "text" && text.runs).toContainEqual(run);
    expect(list.type === "list" && list.items[0]).toEqual([run]);
    expect(parseInlineRuns(`**$${math}$**`)).toEqual([run]);
    const [table] = parseContentBlocks(`| a | b |\n| --- | --- |\n| $${math}$ | $P(A\\|B)$ |`);
    if (table.type !== "table") throw new Error("not a table");
    expect(table.rows[0].flatMap(parseInlineRuns)).toEqual([run, { type: "math", text: "P(A|B)" }]);
  });

  test("dollar signs that are no formula leave the text as it is", () => {
    const code = "echo $HOME/a_b ${x} $PATH\n$$ {a}^\\n";
    expect(parseContentBlocks(`\`\`\`sh\n${code}\n\`\`\``)).toEqual([{ type: "code", lang: "sh", content: code }]);
    expect(parseInlineRuns("`$a_b {c}$` costs \\$5_000 or $20")).toEqual([
      { type: "code", text: "$a_b {c}$" },
      { type: "text", text: " costs $5_000 or $20" },
    ]);
  });

  test("shell variables and escapes between two dollar signs stay text", () => {
    const text = (raw: string) => parseInlineRuns(raw).map((r) => (r.type === "text" ? r.text : `<${r.type}>`)).join("");
    expect(text("Use $HOME with my\\_file or $PATH")).toBe("Use $HOME with my_file or $PATH");
    expect(text("$FOO \\*x\\* $BAR")).toBe("$FOO *x* $BAR");
    expect(text("export PATH=$HOME/a_b:$PATH")).toBe("export PATH=$HOME/a_b:$PATH");
    expect(parseInlineRuns("the $n$th one")).toContainEqual({ type: "math", text: "n" });
    const last = parseContentBlocks("~~~sh\n$$ x\n~~~\n\nthen my\\_file is").at(-1);
    expect(last?.type === "text" && last.runs).toEqual([{ type: "text", text: "then my_file is" }]);
  });

  test("a command named like something every object has is only its name", () => {
    const shown = ["\\constructor", "\\toString", "\\not{constructor}"].map((m) => parseInlineRuns(`$${m}$`));
    expect(shown.map(([r]) => r.type === "math" && r.text)).toEqual(["constructor", "toString", "constructor\u0338"]);
  });

  test("a very long formula is read in time", () => {
    const start = Date.now();
    parseContentBlocks(`$$${"2\\sin\\theta".repeat(5000)}$$`);
    expect(Date.now() - start < 1000).toBe(true);
  });
});
