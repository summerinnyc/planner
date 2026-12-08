// Calculator: a small parser (no eval). "a + b%" means a plus b percent of a, like a shop calculator.
(function () {
  function tokenize(s) {
    const out = [];
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === " " || c === ",") { i++; continue; }
      if (/[0-9.]/.test(c)) {
        let j = i;
        while (j < s.length && /[0-9.,]/.test(s[j])) j++;
        const raw = s.slice(i, j).replace(/,/g, "");
        if ((raw.match(/\./g) || []).length > 1) throw new Error("num");
        out.push({ t: "n", v: raw === "." ? 0 : parseFloat(raw) });
        i = j; continue;
      }
      if ("+-*/()%".includes(c)) { out.push({ t: c }); i++; continue; }
      throw new Error("char");
    }
    return out;
  }
  function evaluate(src) {
    const tk = tokenize(src);
    let p = 0;
    const peek = () => tk[p] && tk[p].t;
    function factor() {
      let neg = false;
      while (peek() === "-" || peek() === "+") { if (tk[p].t === "-") neg = !neg; p++; }
      let v;
      if (peek() === "n") v = tk[p++].v;
      else if (peek() === "(") { p++; v = expr(); if (peek() === ")") p++; }
      else throw new Error("syntax");
      // 2(3) means 2×(3)
      let pct = false;
      while (peek() === "%") { p++; pct = true; }
      return { v: neg ? -v : v, pct };
    }
    function term() {
      let f = factor();
      let had = false, v = f.v;
      while (peek() === "*" || peek() === "/" || peek() === "(" || peek() === "n") {
        const op = peek() === "/" ? "/" : "*";
        if (peek() === "*" || peek() === "/") p++;
        const g = factor();
        const left = f.pct && !had ? v / 100 : v;
        const right = g.pct ? g.v / 100 : g.v;
        if (op === "/" && right === 0) throw new Error("div0");
        v = op === "*" ? left * right : left / right;
        had = true; f = { pct: false };
      }
      return had ? { v, pct: false } : { v, pct: f.pct };
    }
    function expr() {
      const first = term();
      let v = first.pct ? first.v / 100 : first.v;
      while (peek() === "+" || peek() === "-") {
        const op = tk[p++].t;
        const r = term();
        const rv = r.pct ? v * r.v / 100 : r.v;
        v = op === "+" ? v + rv : v - rv;
      }
      return v;
    }
    if (!tk.length) throw new Error("empty");
    const v = expr();
    if (p < tk.length) throw new Error("syntax");
    if (!isFinite(v)) throw new Error("inf");
    return Number(v.toPrecision(12));
  }
  function fmtNum(n) {
    if (!isFinite(n)) return "";
    const neg = n < 0, a = Math.abs(n);
    if (a >= 1e15 || (a > 0 && a < 1e-9)) return (neg ? "-" : "") + a.toExponential(6);
    const [i, d] = String(a).split(".");
    return (neg ? "-" : "") + i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d ? "." + d : "");
  }
  // show the typed expression with commas and nice operator signs
  function pretty(s) {
    return s.replace(/\d+(\.\d*)?/g, (m) => {
      const [i, d] = m.split(".");
      return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (d != null ? "." + d : "");
    }).replace(/\*/g, "×").replace(/\//g, "÷").replace(/-/g, "−").replace(/([+×÷−])/g, " $1 ").replace(/\s+/g, " ").trim();
  }
  (typeof window !== "undefined" ? window : globalThis).Calc = { evaluate, fmtNum, pretty };
  if (typeof module !== "undefined") module.exports = { evaluate, fmtNum, pretty };
})();
