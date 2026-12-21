/* ============================================================
 * Lukit Json编辑器 — Official @taolito/lukit-plugin-sdk Client
 * ============================================================ */
(function () {
  "use strict";

  const SETTINGS_STORAGE_KEY = "lukit_json_editor_settings_v1";
  const DEFAULT_SETTINGS = {
    indent: 4,
    wordWrap: false,
    autoSortOnFormat: false,
  };

  /* ------------------------------------------------------------
   * 0. Lukit SDK Initialization & Host Bridge
   * ------------------------------------------------------------ */
  // Track active Lukit feature entry BEFORE LukitSDK registers its message listener,
  // so any featureCode carried on lukit:input / lukit:feature / lukit:route updates
  // activeFeatureCode before handleHostInput() runs.
  let activeFeatureCode = "json-editor";
  let onFeatureCodeChanged = null;
  let onPluginShown = null;

  function setActiveFeatureCode(code) {
    const normalized = typeof code === "string" && code.trim() ? code.trim() : "json-editor";
    if (normalized !== activeFeatureCode) {
      activeFeatureCode = normalized;
      if (typeof onFeatureCodeChanged === "function") {
        onFeatureCodeChanged(activeFeatureCode);
      }
    }
  }

  function isJavaToJsonEntry() {
    return activeFeatureCode === "java-to-json";
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("message", (event) => {
      const msg = event && event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "lukit:feature" || msg.type === "lukit:session") {
        const fc = msg.featureCode || msg.code;
        if (typeof fc === "string" && fc.trim()) setActiveFeatureCode(fc);
        return;
      }
      if (msg.type === "lukit:input" && typeof msg.featureCode === "string" && msg.featureCode.trim()) {
        setActiveFeatureCode(msg.featureCode);
        return;
      }
      if (msg.type === "lukit:route") {
        if (msg.params && typeof msg.params.featureCode === "string" && msg.params.featureCode.trim()) {
          setActiveFeatureCode(msg.params.featureCode);
        } else if (msg.route === "java-to-json" || msg.route === "json-editor") {
          setActiveFeatureCode(msg.route);
        }
        return;
      }
      if (msg.type === "lukit:lifecycle" && msg.state === "shown") {
        if (typeof onPluginShown === "function") onPluginShown(msg);
      }
    });
  }

  const lukit =
    window.LukitSDK && typeof window.LukitSDK.createClient === "function"
      ? window.LukitSDK.createClient({ defaultTimeoutMs: 10000, bindEscapeKey: false })
      : null;

  (function detectInitialFeatureCode() {
    try {
      if (lukit && typeof lukit.getWindowContext === "function") {
        const ctx = lukit.getWindowContext();
        if (ctx && typeof ctx.featureCode === "string" && ctx.featureCode.trim()) {
          setActiveFeatureCode(ctx.featureCode);
          return;
        }
      }
    } catch (_) {}
    try {
      const params = new URLSearchParams(window.location.search);
      const q = params.get("feature") || params.get("featureCode");
      if (q && q.trim()) setActiveFeatureCode(q);
    } catch (_) {}
  })();

  function applyThemePayload(msg) {
    if (!msg || typeof msg !== "object") return;
    const raw = msg.resolvedTheme || msg.theme || "dark";
    const resolved =
      raw === "light"
        ? "light"
        : raw === "dark"
          ? "dark"
          : window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light";
    const material = msg.material === "acrylic" ? "acrylic" : "mica";
    document.documentElement.setAttribute("data-resolved-theme", resolved);
    document.documentElement.setAttribute("data-material", material);
  }

  async function initHostTheme() {
    if (window.__LUKIT_THEME__) {
      applyThemePayload(window.__LUKIT_THEME__);
    } else if (window.matchMedia) {
      applyThemePayload({
        resolvedTheme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
      });
    }
    if (!lukit) return;
    lukit.onThemeChange((theme) => applyThemePayload(theme));
    try {
      const info = await lukit.theme.get();
      if (info) applyThemePayload(info);
    } catch (_) {}
  }

  /* ------------------------------------------------------------
   * 1. Self-Contained JSON5 Parser (RFC 8259 + Full JSON5)
   * ------------------------------------------------------------ */
  function parseJSON5(source) {
    let i = 0;
    const len = source.length;
    const features = new Set();

    function locAt(pos) {
      let line = 1;
      let col = 1;
      for (let k = 0; k < pos && k < len; k++) {
        if (source[k] === "\n") {
          line++;
          col = 1;
        } else {
          col++;
        }
      }
      return { line, column: col, index: pos };
    }

    function fail(msg, pos = i) {
      const loc = locAt(pos);
      const err = new Error(msg);
      err.line = loc.line;
      err.column = loc.column;
      err.index = loc.index;
      throw err;
    }

    function isWhitespace(ch) {
      return (
        ch === " " ||
        ch === "\t" ||
        ch === "\r" ||
        ch === "\n" ||
        ch === "\v" ||
        ch === "\f" ||
        ch === "\u00A0" ||
        ch === "\uFEFF"
      );
    }

    function isIdentStart(ch) {
      return ch && (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) > 127);
    }

    function isIdentPart(ch) {
      return ch && (/[A-Za-z0-9_$]/.test(ch) || ch.charCodeAt(0) > 127);
    }

    function skipSpaceAndComments() {
      while (i < len) {
        const ch = source[i];
        if (isWhitespace(ch)) {
          i++;
          continue;
        }
        if (ch === "/" && source[i + 1] === "/") {
          features.add("单行注释");
          i += 2;
          while (i < len && source[i] !== "\n" && source[i] !== "\r") i++;
          continue;
        }
        if (ch === "/" && source[i + 1] === "*") {
          features.add("块级注释");
          const start = i;
          i += 2;
          let closed = false;
          while (i < len) {
            if (source[i] === "*" && source[i + 1] === "/") {
              i += 2;
              closed = true;
              break;
            }
            i++;
          }
          if (!closed) fail("多行注释 /* 未正确闭合", start);
          continue;
        }
        break;
      }
    }

    function parseString() {
      const quote = source[i];
      const start = i;
      if (quote === "'") features.add("单引号字符串");
      i++;
      let out = "";
      while (i < len) {
        const ch = source[i];
        if (ch === quote) {
          i++;
          return out;
        }
        if (ch === "\\") {
          i++;
          if (i >= len) fail("字符串转义未结束", start);
          const esc = source[i++];
          switch (esc) {
            case '"': out += '"'; break;
            case "'": out += "'"; break;
            case "\\": out += "\\"; break;
            case "/": out += "/"; break;
            case "b": out += "\b"; break;
            case "f": out += "\f"; break;
            case "n": out += "\n"; break;
            case "r": out += "\r"; break;
            case "t": out += "\t"; break;
            case "v": out += "\v"; break;
            case "0": out += "\0"; break;
            case "\n": features.add("多行字符串"); break;
            case "\r":
              features.add("多行字符串");
              if (source[i] === "\n") i++;
              break;
            case "x": {
              features.add("十六进制转义");
              const hex = source.slice(i, i + 2);
              if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail("无效的 \\x 转义序列", i - 2);
              out += String.fromCharCode(parseInt(hex, 16));
              i += 2;
              break;
            }
            case "u": {
              const hex = source.slice(i, i + 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("无效的 \\u Unicode 转义", i - 2);
              out += String.fromCharCode(parseInt(hex, 16));
              i += 4;
              break;
            }
            default:
              out += esc;
          }
        } else if (ch === "\n" || ch === "\r") {
          fail("字符串中存在未转义的换行符", i);
        } else {
          out += ch;
          i++;
        }
      }
      fail("字符串未闭合，缺少结束引号 " + quote, start);
    }

    function parseIdentifier() {
      const start = i;
      if (!isIdentStart(source[i])) fail("期望属性名（键）", i);
      i++;
      while (i < len && isIdentPart(source[i])) i++;
      features.add("无引号键名");
      return source.slice(start, i);
    }

    function parseNumber() {
      const start = i;
      let sign = 1;
      if (source[i] === "+") {
        features.add("正号数值");
        i++;
      } else if (source[i] === "-") {
        sign = -1;
        i++;
      }

      if (source.startsWith("Infinity", i)) {
        features.add("特殊数值");
        i += 8;
        return sign * Infinity;
      }
      if (source.startsWith("NaN", i)) {
        features.add("特殊数值");
        i += 3;
        return NaN;
      }

      if (source[i] === "0" && (source[i + 1] === "x" || source[i + 1] === "X")) {
        features.add("十六进制数");
        i += 2;
        const hexStart = i;
        while (i < len && /[0-9a-fA-F]/.test(source[i])) i++;
        if (i === hexStart) fail("无效的十六进制数值", start);
        return sign * parseInt(source.slice(hexStart, i), 16);
      }

      const numStart = i;
      let hasDigits = false;
      if (source[i] === ".") features.add("简写小数");
      while (i < len && /[0-9]/.test(source[i])) {
        i++;
        hasDigits = true;
      }
      if (source[i] === ".") {
        i++;
        const fracStart = i;
        while (i < len && /[0-9]/.test(source[i])) {
          i++;
          hasDigits = true;
        }
        if (i === fracStart && hasDigits) features.add("简写小数");
      }
      if (!hasDigits) fail("无效的数值字面量", start);

      if (source[i] === "e" || source[i] === "E") {
        i++;
        if (source[i] === "+" || source[i] === "-") i++;
        const expStart = i;
        while (i < len && /[0-9]/.test(source[i])) i++;
        if (i === expStart) fail("指数部分缺少数字", start);
      }

      const raw = source.slice(numStart, i);
      const val = Number(raw);
      if (Number.isNaN(val)) fail("无法解析数值: " + raw, start);
      return sign * val;
    }

    function parseArray() {
      const arr = [];
      i++;
      skipSpaceAndComments();
      if (source[i] === "]") {
        i++;
        return arr;
      }
      while (i < len) {
        arr.push(parseValue());
        skipSpaceAndComments();
        if (source[i] === ",") {
          i++;
          skipSpaceAndComments();
          if (source[i] === "]") {
            features.add("尾随逗号");
            i++;
            return arr;
          }
        } else if (source[i] === "]") {
          i++;
          return arr;
        } else {
          fail('数组元素之间缺少逗号 "," 或缺少闭合 "]"');
        }
      }
      fail('数组未闭合，缺少 "]"');
    }

    function parseObject() {
      const obj = {};
      i++;
      skipSpaceAndComments();
      if (source[i] === "}") {
        i++;
        return obj;
      }
      while (i < len) {
        let key;
        if (source[i] === '"' || source[i] === "'") {
          key = parseString();
        } else if (isIdentStart(source[i])) {
          key = parseIdentifier();
        } else {
          fail("期望对象键名（双引号、单引号或标识符）");
        }
        skipSpaceAndComments();
        if (source[i] !== ":") fail('键 "' + key + '" 后缺少冒号 ":"');
        i++;
        obj[key] = parseValue();
        skipSpaceAndComments();
        if (source[i] === ",") {
          i++;
          skipSpaceAndComments();
          if (source[i] === "}") {
            features.add("尾随逗号");
            i++;
            return obj;
          }
        } else if (source[i] === "}") {
          i++;
          return obj;
        } else {
          fail('对象属性之间缺少逗号 "," 或缺少闭合 "}"');
        }
      }
      fail('对象未闭合，缺少 "}"');
    }

    function parseValue() {
      skipSpaceAndComments();
      if (i >= len) fail("意外到达输入末尾，期望 JSON 值");
      const ch = source[i];
      if (ch === "{") return parseObject();
      if (ch === "[") return parseArray();
      if (ch === '"' || ch === "'") return parseString();
      if (ch === "-" || ch === "+" || ch === "." || (ch >= "0" && ch <= "9")) return parseNumber();
      if (source.startsWith("true", i) && !isIdentPart(source[i + 4])) { i += 4; return true; }
      if (source.startsWith("false", i) && !isIdentPart(source[i + 5])) { i += 5; return false; }
      if (source.startsWith("null", i) && !isIdentPart(source[i + 4])) { i += 4; return null; }
      if (source.startsWith("Infinity", i) && !isIdentPart(source[i + 8])) return parseNumber();
      if (source.startsWith("NaN", i) && !isIdentPart(source[i + 3])) return parseNumber();
      fail('无法识别的字符 "' + ch + '"');
    }

    const value = parseValue();
    skipSpaceAndComments();
    if (i < len) {
      fail('JSON 根结构后存在多余内容 "' + source.slice(i, i + 12) + '"');
    }
    return { value, features: Array.from(features) };
  }


  /* ------------------------------------------------------------
   * 1.5 Java toString() Parser (Lombok / Record / IDEA / Commons / Map / List)
   * ------------------------------------------------------------ */
  function looksLikeJavaToString(text) {
    const t = (text || "").trim();
    if (t.length < 3) return false;
    if (/^[A-Za-z_$][\w$.]*(?:@[0-9a-fA-F]+)?\s*\([\s\S]*=[\s\S]*\)$/.test(t)) return true;
    if (/^[A-Za-z_$][\w$.]*(?:@[0-9a-fA-F]+)?\s*\{[\s\S]*=[\s\S]*\}$/.test(t)) return true;
    if (/^[A-Za-z_$][\w$.]*@[0-9a-fA-F]+\[[\s\S]*=[\s\S]*\]$/.test(t)) return true;
    if (/^\{\s*[^\{\}\[\]:,"'=\s][^\{\}\[\]:,=]*=[\s\S]*\}$/.test(t)) return true;
    if (/^\[\s*[A-Za-z_$][\w$.]*(?:@[0-9a-fA-F]+)?\s*[\(\{][\s\S]*=[\s\S]*[\)\}][\s\S]*\]$/.test(t)) return true;
    if (/^\[\s*\{\s*[^\{\}\[\]:,"'=\s][^\{\}\[\]:,=]*=[\s\S]*\}\s*(?:,[\s\S]*)?\]$/.test(t)) return true;
    return false;
  }

  function parseJavaToString(source) {
    const str = (source || "").trim();
    const len = str.length;
    let i = 0;

    function skipWs() {
      while (i < len && /\s/.test(str[i])) i++;
    }

    function matchClassHeader() {
      const rest = str.slice(i);
      const m = rest.match(/^([A-Za-z_$][\w$.]*(?:@[0-9a-fA-F]+)?)\s*([(\[{])/);
      if (!m) return null;
      const open = m[2];
      // For ClassName[...], only treat as object header if it has @hex (Apache Commons) or key=val inside
      if (open === "[") {
        if (!m[1].includes("@")) return null;
      }
      return {
        fullLen: m[0].length,
        open,
        close: open === "(" ? ")" : open === "{" ? "}" : "]",
      };
    }

    function parseQuoted(quote) {
      i++; // skip opening quote
      let out = "";
      while (i < len) {
        const ch = str[i];
        if (ch === "\\" && i + 1 < len) {
          const next = str[i + 1];
          if (next === "n") out += "\n";
          else if (next === "r") out += "\r";
          else if (next === "t") out += "\t";
          else if (next === "\\" || next === "'" || next === '"') out += next;
          else out += "\\" + next;
          i += 2;
          continue;
        }
        if (ch === quote) {
          i++;
          return out;
        }
        out += ch;
        i++;
      }
      return out;
    }

    function coerceScalar(raw) {
      const s = raw.trim();
      if (s === "") return "";
      if (s === "null") return null;
      if (s === "true") return true;
      if (s === "false") return false;
      // Preserve leading-zero strings like "00123" or "0138..."
      if (/^-?0\d+$/.test(s)) return s;
      // Safe integer check (preserve 16+ digit Snowflake IDs as strings)
      if (/^-?(?:0|[1-9]\d*)$/.test(s)) {
        const n = Number(s);
        if (Number.isSafeInteger(n) && String(n) === s) return n;
        return s;
      }
      if (/^-?(?:0|[1-9]\d*)\.\d+(?:[eE][+-]?\d+)?$/.test(s)) {
        const n = Number(s);
        if (Number.isFinite(n)) return n;
      }
      return s;
    }

    function parseKey(closeChar) {
      skipWs();
      if (str[i] === '"' || str[i] === "'") {
        const q = parseQuoted(str[i]);
        skipWs();
        return q;
      }
      const start = i;
      while (i < len && str[i] !== "=" && str[i] !== closeChar && str[i] !== ",") {
        i++;
      }
      return str.slice(start, i).trim();
    }

    function parseObjectBody(closeChar) {
      const obj = {};
      skipWs();
      if (str[i] === closeChar) {
        i++;
        return obj;
      }
      while (i < len) {
        skipWs();
        if (str[i] === closeChar) {
          i++;
          return obj;
        }
        const key = parseKey(closeChar);
        skipWs();
        if (str[i] !== "=") {
          throw new Error("Java toString 缺少 '=' 分隔符（位置 " + i + "）");
        }
        i++; // skip '='
        const val = parseValue(closeChar);
        if (key !== "") obj[key] = val;
        skipWs();
        if (str[i] === ",") {
          i++;
          continue;
        }
        if (str[i] === closeChar) {
          i++;
          return obj;
        }
        throw new Error("Java toString 缺少 ',' 或 '" + closeChar + "'（位置 " + i + "）");
      }
      throw new Error("Java toString 对象未闭合，缺少 '" + closeChar + "'");
    }

    function parseArrayBody() {
      const arr = [];
      skipWs();
      if (str[i] === "]") {
        i++;
        return arr;
      }
      while (i < len) {
        skipWs();
        if (str[i] === "]") {
          i++;
          return arr;
        }
        arr.push(parseValue("]"));
        skipWs();
        if (str[i] === ",") {
          i++;
          continue;
        }
        if (str[i] === "]") {
          i++;
          return arr;
        }
        throw new Error("Java toString 数组缺少 ',' 或 ']'（位置 " + i + "）");
      }
      throw new Error("Java toString 数组未闭合，缺少 ']'");
    }

    function looksLikeMapAtCurrent() {
      if (str[i] !== "{") return false;
      let j = i + 1;
      while (j < len && /\s/.test(str[j])) j++;
      if (str[j] === "}") return true;
      if (str[j] === '"' || str[j] === "'") {
        const q = str[j++];
        while (j < len && str[j] !== q) {
          if (str[j] === "\\") j += 2;
          else j++;
        }
        if (j < len) j++;
        while (j < len && /\s/.test(str[j])) j++;
        return str[j] === "=";
      }
      while (j < len && !/[{}\[\],=:]/.test(str[j])) j++;
      return str[j] === "=";
    }

    function parseValue(stopChar) {
      skipWs();
      if (i >= len || str[i] === "," || str[i] === stopChar) return "";

      if (str[i] === '"' || str[i] === "'") {
        const save = i;
        const val = parseQuoted(str[i]);
        skipWs();
        if (i >= len || str[i] === "," || str[i] === stopChar) return val;
        i = save;
      }

      if (str[i] === "[") {
        i++;
        return parseArrayBody();
      }

      if (str[i] === "{") {
        if (looksLikeMapAtCurrent()) {
          i++;
          return parseObjectBody("}");
        }
        // Embedded standard JSON object inside a Java field
        const start = i;
        let depth = 0;
        let inQ = null;
        while (i < len) {
          const ch = str[i];
          if (inQ) {
            if (ch === "\\") { i += 2; continue; }
            if (ch === inQ) inQ = null;
          } else {
            if (ch === '"' || ch === "'") inQ = ch;
            else if (ch === "{") depth++;
            else if (ch === "}") {
              depth--;
              if (depth === 0) { i++; break; }
            }
          }
          i++;
        }
        const slice = str.slice(start, i);
        try {
          return parseJSON5(slice).value;
        } catch (_) {
          return slice;
        }
      }

      const header = matchClassHeader();
      if (header) {
        const save = i;
        i += header.fullLen;
        try {
          return parseObjectBody(header.close);
        } catch (_) {
          i = save;
        }
      }

      // Unquoted scalar (supports spaces, dates, URLs with =, nested parens like "foo (bar)")
      const start = i;
      let parenDepth = 0;
      let bracketDepth = 0;
      let braceDepth = 0;
      while (i < len) {
        const ch = str[i];
        if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
          if (ch === "," || ch === stopChar) break;
        }
        if (ch === "(") parenDepth++;
        else if (ch === ")" && parenDepth > 0) parenDepth--;
        else if (ch === "[") bracketDepth++;
        else if (ch === "]" && bracketDepth > 0) bracketDepth--;
        else if (ch === "{") braceDepth++;
        else if (ch === "}" && braceDepth > 0) braceDepth--;
        i++;
      }
      return coerceScalar(str.slice(start, i));
    }

    skipWs();
    if (len === 0) throw new Error("输入为空");
    const result = parseValue("");
    skipWs();
    if (i < len) {
      throw new Error("解析完成后存在多余字符: " + str.slice(i, i + 16));
    }
    if (result === null || typeof result !== "object") {
      throw new Error("未识别为有效的 Java toString 对象或集合");
    }
    return result;
  }

  /* ------------------------------------------------------------
   * 2. Code Folding Range Scanner (String & Comment Aware)
   * ------------------------------------------------------------ */
  function computeFoldRanges(text) {
    const ranges = new Map();
    const stack = [];
    let line = 1;
    let col = 0;
    const len = text.length;

    for (let i = 0; i < len; i++) {
      const ch = text[i];
      if (ch === "\n") {
        line++;
        col = 0;
        continue;
      }
      if (ch === "/" && text[i + 1] === "/") {
        i += 2;
        col += 2;
        while (i < len && text[i] !== "\n") { i++; col++; }
        i--;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        i += 2;
        col += 2;
        while (i < len && !(text[i] === "*" && text[i + 1] === "/")) {
          if (text[i] === "\n") { line++; col = 0; }
          else { col++; }
          i++;
        }
        if (i < len) { i += 1; col += 2; }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        i++;
        col++;
        while (i < len) {
          if (text[i] === "\\") { i += 2; col += 2; continue; }
          if (text[i] === q) { col++; break; }
          if (text[i] === "\n") { line++; col = 0; }
          else { col++; }
          i++;
        }
        continue;
      }
      if (ch === "{" || ch === "[") {
        stack.push({ openChar: ch, closeChar: ch === "{" ? "}" : "]", startLine: line, openCol: col });
      } else if (ch === "}" || ch === "]") {
        if (stack.length > 0 && stack[stack.length - 1].closeChar === ch) {
          const top = stack.pop();
          if (line > top.startLine && !ranges.has(top.startLine)) {
            ranges.set(top.startLine, {
              startLine: top.startLine,
              endLine: line,
              openChar: top.openChar,
              closeChar: ch,
              openCol: top.openCol,
              closeCol: col,
              hiddenLines: line - top.startLine,
            });
          }
        }
      }
      col++;
    }
    return ranges;
  }

  /* ------------------------------------------------------------
   * 3. JSON5 Syntax Highlighter
   * ------------------------------------------------------------ */
  function escapeHtml(str) {
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function applySearchHighlight(escapedText, query) {
    if (!query || query.startsWith("$")) return escapedText;
    const safeQ = escapeHtml(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!safeQ) return escapedText;
    return escapedText.replace(new RegExp(safeQ, "gi"), (m) => '<span class="tok-match">' + m + "</span>");
  }

  function highlightJSON5(text, searchQuery) {
    let out = "";
    let i = 0;
    const len = text.length;

    function nextNonSpaceChar(pos) {
      while (pos < len) {
        const c = text[pos];
        if (c === " " || c === "\t" || c === "\r" || c === "\n") { pos++; continue; }
        if (c === "/" && text[pos + 1] === "/") {
          pos += 2;
          while (pos < len && text[pos] !== "\n") pos++;
          continue;
        }
        if (c === "/" && text[pos + 1] === "*") {
          pos += 2;
          while (pos < len && !(text[pos] === "*" && text[pos + 1] === "/")) pos++;
          pos += 2;
          continue;
        }
        return c;
      }
      return "";
    }

    while (i < len) {
      const ch = text[i];
      if (ch === "/" && text[i + 1] === "/") {
        let end = i + 2;
        while (end < len && text[end] !== "\n") end++;
        out += '<span class="tok-comment">' + applySearchHighlight(escapeHtml(text.slice(i, end)), searchQuery) + "</span>";
        i = end;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        let end = i + 2;
        while (end < len && !(text[end] === "*" && text[end + 1] === "/")) end++;
        if (end < len) end += 2;
        out += '<span class="tok-comment">' + applySearchHighlight(escapeHtml(text.slice(i, end)), searchQuery) + "</span>";
        i = end;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        let end = i + 1;
        while (end < len) {
          if (text[end] === "\\") { end += 2; continue; }
          if (text[end] === q) { end++; break; }
          if (text[end] === "\n") break;
          end++;
        }
        const cls = nextNonSpaceChar(end) === ":" ? "tok-key" : "tok-str";
        out += '<span class="' + cls + '">' + applySearchHighlight(escapeHtml(text.slice(i, end)), searchQuery) + "</span>";
        i = end;
        continue;
      }
      if ((ch >= "0" && ch <= "9") || ((ch === "-" || ch === "+" || ch === ".") && /[0-9.]/.test(text[i + 1] || ""))) {
        let end = i + 1;
        if (ch === "0" && (text[end] === "x" || text[end] === "X")) {
          end++;
          while (end < len && /[0-9a-fA-F]/.test(text[end])) end++;
        } else {
          while (end < len && /[0-9eE.+\-]/.test(text[end])) end++;
        }
        out += '<span class="tok-num">' + applySearchHighlight(escapeHtml(text.slice(i, end)), searchQuery) + "</span>";
        i = end;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch) || ch.charCodeAt(0) > 127) {
        let end = i + 1;
        while (end < len && (/[A-Za-z0-9_$]/.test(text[end]) || text[end].charCodeAt(0) > 127)) end++;
        const word = text.slice(i, end);
        let cls = "tok-punct";
        if (nextNonSpaceChar(end) === ":") cls = "tok-key";
        else if (word === "true" || word === "false") cls = "tok-bool";
        else if (word === "null") cls = "tok-null";
        else if (word === "Infinity" || word === "NaN") cls = "tok-num";
        out += '<span class="' + cls + '">' + applySearchHighlight(escapeHtml(word), searchQuery) + "</span>";
        i = end;
        continue;
      }
      if ("{}[]:,".includes(ch)) {
        out += '<span class="tok-punct">' + ch + "</span>";
        i++;
        continue;
      }
      out += escapeHtml(ch);
      i++;
    }
    if (text.endsWith("\n")) out += " ";
    return out;
  }

  /* ------------------------------------------------------------
   * 4. Transforms, JSONPath & Clipboard Helpers
   * ------------------------------------------------------------ */
  function sortKeysDeep(val) {
    if (Array.isArray(val)) return val.map(sortKeysDeep);
    if (val && typeof val === "object") {
      const sorted = {};
      Object.keys(val).sort((a, b) => a.localeCompare(b)).forEach((k) => {
        sorted[k] = sortKeysDeep(val[k]);
      });
      return sorted;
    }
    return val;
  }

  function countKeys(val) {
    let keys = 0;
    function walk(v) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        const ks = Object.keys(v);
        keys += ks.length;
        ks.forEach((k) => walk(v[k]));
      }
    }
    walk(val);
    return keys;
  }

  function byteLength(str) {
    return new TextEncoder().encode(str).length;
  }

  function formatBytes(b) {
    return b < 1024 ? b + " B" : (b / 1024).toFixed(2) + " KB";
  }

  function encodeUnicodeNonAscii(str) {
    return str.replace(/[\u0080-\uFFFF]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
  }

  function decodeUnicodeEscapes(str) {
    return str.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  function evaluateJSONPath(root, pathExpr) {
    const raw = (pathExpr || "").trim();
    if (!raw) return { ok: false };
    let expr = raw;
    if (expr === "$") return { ok: true, value: root };
    if (!expr.startsWith("$")) {
      if (expr.startsWith(".") || expr.startsWith("[")) expr = "$" + expr;
      else expr = "$." + expr;
    }

    const tokens = [];
    const re = /\.([A-Za-z0-9_$\u4e00-\u9fa5\-]+)|\[(\*|\d+)\]|\[['"]([^'"]+)['"]\]/g;
    let match;
    let lastIndex = 1;
    while ((match = re.exec(expr)) !== null) {
      if (match.index !== lastIndex) return { ok: false, error: "路径语法无效" };
      lastIndex = re.lastIndex;
      if (match[1] !== undefined) tokens.push({ type: "key", value: match[1] });
      else if (match[2] === "*") tokens.push({ type: "wildcard" });
      else if (match[2] !== undefined) tokens.push({ type: "index", value: Number(match[2]) });
      else if (match[3] !== undefined) tokens.push({ type: "key", value: match[3] });
    }
    if (lastIndex !== expr.length || tokens.length === 0) {
      return { ok: false, error: "路径未完整匹配" };
    }

    function step(cur, idx) {
      if (idx >= tokens.length) return { ok: true, value: cur };
      const tok = tokens[idx];
      if (cur === null || cur === undefined || typeof cur !== "object") {
        return { ok: false };
      }
      if (tok.type === "wildcard") {
        if (!Array.isArray(cur)) return { ok: false };
        const results = [];
        for (const item of cur) {
          const r = step(item, idx + 1);
          if (r.ok) results.push(r.value);
        }
        return results.length > 0 ? { ok: true, value: results } : { ok: false };
      }
      if (tok.type === "index") {
        if (!Array.isArray(cur) || tok.value < 0 || tok.value >= cur.length) return { ok: false };
        return step(cur[tok.value], idx + 1);
      }
      if (Array.isArray(cur)) {
        if (/^\d+$/.test(tok.value)) {
          const n = Number(tok.value);
          if (n >= 0 && n < cur.length) return step(cur[n], idx + 1);
        }
        return { ok: false };
      }
      if (!Object.prototype.hasOwnProperty.call(cur, tok.value)) return { ok: false };
      return step(cur[tok.value], idx + 1);
    }

    const res = step(root, 0);
    if (!res.ok) return { ok: false, error: "未找到节点: " + raw };
    return res;
  }

  async function writeClipboard(text) {
    if (lukit && lukit.clipboard && typeof lukit.clipboard.write === "function") {
      try {
        await lukit.clipboard.write(text);
        return true;
      } catch (_) {}
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  async function readClipboard() {
    if (lukit && lukit.clipboard && typeof lukit.clipboard.read === "function") {
      try {
        const res = await lukit.clipboard.read();
        if (res && typeof res.text === "string") return res.text;
      } catch (_) {}
    }
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        return await navigator.clipboard.readText();
      }
    } catch (_) {}
    return "";
  }

  /* ------------------------------------------------------------
   * 5. State & Cloud-Synced Settings (lukit.sync + localStorage)
   * ------------------------------------------------------------ */
  function normalizeSettings(raw) {
    if (!raw || typeof raw !== "object") return { ...DEFAULT_SETTINGS };
    return {
      indent: raw.indent === 2 || raw.indent === 4 || raw.indent === "\t" ? raw.indent : 4,
      wordWrap: Boolean(raw.wordWrap),
      autoSortOnFormat: Boolean(raw.autoSortOnFormat),
    };
  }

  function loadLocalSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      return raw ? normalizeSettings(JSON.parse(raw)) : { ...DEFAULT_SETTINGS };
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  const initialSettings = loadLocalSettings();

  const state = {
    rawText: "",
    parsedOk: false,
    parsedValue: null,
    json5Features: [],
    error: null,
    viewMode: "code",
    settingsOpen: false,
    indent: initialSettings.indent,
    wordWrap: initialSettings.wordWrap,
    autoSortOnFormat: initialSettings.autoSortOnFormat,
    searchQuery: "",
    selectedPath: "$",
    selectedValue: null,
    lastLoadedHostPayload: "",
    collapsedPaths: new Set(),
    foldRanges: new Map(),
    foldedLines: new Set(),
  };

  async function hydrateSyncedSettings() {
    if (!lukit || !lukit.sync) return;
    try {
      const data = await lukit.sync.read();
      if (data && typeof data === "object" && Object.keys(data).length > 0) {
        const merged = normalizeSettings(data);
        state.indent = merged.indent;
        state.wordWrap = merged.wordWrap;
        state.autoSortOnFormat = merged.autoSortOnFormat;
        syncSettingsUI();
      }
    } catch (_) {}
  }

  function persistSettings() {
    const payload = {
      indent: state.indent,
      wordWrap: state.wordWrap,
      autoSortOnFormat: state.autoSortOnFormat,
    };
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {}
    if (lukit && lukit.sync) {
      lukit.sync.write(payload).catch(() => {});
    }
  }

  /* ------------------------------------------------------------
   * 6. DOM References & UI Helpers
   * ------------------------------------------------------------ */
  const el = {
    mainPanel: document.getElementById("mainPanel"),
    settingsPanel: document.getElementById("settingsPanel"),
    btnOpenSettings: document.getElementById("btnOpenSettings"),
    btnBackFromSettings: document.getElementById("btnBackFromSettings"),
    tabCode: document.getElementById("tabCode"),
    tabTree: document.getElementById("tabTree"),
    indentBtns: document.querySelectorAll(".indent-opt"),
    toggleWordWrap: document.getElementById("toggleWordWrap"),
    lblWrapToggle: document.getElementById("lblWrapToggle"),
    toggleAutoSort: document.getElementById("toggleAutoSort"),
    lblSortToggle: document.getElementById("lblSortToggle"),
    btnFormat: document.getElementById("btnFormat"),
    btnMinifyCopy: document.getElementById("btnMinifyCopy"),
    btnEscapeCopy: document.getElementById("btnEscapeCopy"),
    btnUnescape: document.getElementById("btnUnescape"),
    btnMore: document.getElementById("btnMore"),
    moreMenu: document.getElementById("moreMenu"),
    actSortKeys: document.getElementById("actSortKeys"),
    actToStrict: document.getElementById("actToStrict"),
    actJavaToJson: document.getElementById("actJavaToJson"),
    actUnicodeDecode: document.getElementById("actUnicodeDecode"),
    actUnicodeEncode: document.getElementById("actUnicodeEncode"),
    actPasteClipboard: document.getElementById("actPasteClipboard"),
    actClear: document.getElementById("actClear"),
    queryBanner: document.getElementById("queryBanner"),
    queryBadge: document.getElementById("queryBadge"),
    queryPreview: document.getElementById("queryPreview"),
    btnCopyQueryResult: document.getElementById("btnCopyQueryResult"),
    codeView: document.getElementById("codeView"),
    treeView: document.getElementById("treeView"),
    lineGutter: document.getElementById("lineGutter"),
    editorStage: document.getElementById("editorStage"),
    editorHighlight: document.getElementById("editorHighlight"),
    editorTextarea: document.getElementById("editorTextarea"),
    btnFoldToggleAll: document.getElementById("btnFoldToggleAll"),
    btnToggleWrap: document.getElementById("btnToggleWrap"),
    btnCopyRaw: document.getElementById("btnCopyRaw"),
    diagnosticBar: document.getElementById("diagnosticBar"),
    diagnosticText: document.getElementById("diagnosticText"),
    btnJumpError: document.getElementById("btnJumpError"),
    treeBreadcrumb: document.getElementById("treeBreadcrumb"),
    treeScroll: document.getElementById("treeScroll"),
    btnCopyPath: document.getElementById("btnCopyPath"),
    btnCopyNode: document.getElementById("btnCopyNode"),
    btnExpandAll: document.getElementById("btnExpandAll"),
    btnCollapseAll: document.getElementById("btnCollapseAll"),
    statusPill: document.getElementById("statusPill"),
    featureTags: document.getElementById("featureTags"),
    statIndentBtn: document.getElementById("statIndentBtn"),
    statBytes: document.getElementById("statBytes"),
    statNodes: document.getElementById("statNodes"),
    statCursor: document.getElementById("statCursor"),
    toast: document.getElementById("toast"),
    toastText: document.getElementById("toastText"),
  };

  let toastTimer = null;
  function showToast(msg, isError = false) {
    el.toastText.textContent = msg;
    el.toast.classList.toggle("is-err", isError);
    el.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove("show"), 2200);
  }

  function flashButtonCopied(btn, label) {
    const original = btn.innerHTML;
    btn.classList.add("copied");
    btn.textContent = "✓ " + label;
    setTimeout(() => {
      btn.classList.remove("copied");
      btn.innerHTML = original;
    }, 1300);
  }

  function indentLabel(indentVal) {
    return indentVal === "\t" ? "Tab" : indentVal + " 格";
  }

  function syncSettingsUI() {
    el.indentBtns.forEach((btn) => {
      const v = btn.getAttribute("data-indent");
      const active = (v === "tab" && state.indent === "\t") || Number(v) === state.indent;
      btn.classList.toggle("active", active);
    });
    el.statIndentBtn.textContent = "缩进：" + indentLabel(state.indent);
    const tabSize = state.indent === "\t" ? 4 : state.indent;
    el.editorHighlight.style.tabSize = String(tabSize);
    el.editorTextarea.style.tabSize = String(tabSize);

    el.editorStage.classList.toggle("wrap-on", state.wordWrap);
    el.btnToggleWrap.classList.toggle("active", state.wordWrap);
    el.toggleWordWrap.setAttribute("aria-checked", String(state.wordWrap));
    el.lblWrapToggle.textContent = state.wordWrap ? "开" : "关";


    el.toggleAutoSort.setAttribute("aria-checked", String(state.autoSortOnFormat));
    el.lblSortToggle.textContent = state.autoSortOnFormat ? "开" : "关";
  }

  function setSettingsOpen(open) {
    state.settingsOpen = open;
    el.mainPanel.classList.toggle("hidden", open);
    el.settingsPanel.classList.toggle("active", open);
    if (open) closePopover();
  }

  function closePopover() {
    el.moreMenu.classList.remove("open");
    el.btnMore.setAttribute("aria-expanded", "false");
  }

  /* ------------------------------------------------------------
   * 7. Parse & Render Pipeline
   * ------------------------------------------------------------ */
  function parseAndUpdate() {
    const txt = state.rawText;
    state.foldRanges = computeFoldRanges(txt);
    for (const ln of Array.from(state.foldedLines)) {
      if (!state.foldRanges.has(ln)) state.foldedLines.delete(ln);
    }

    if (!txt.trim()) {
      state.parsedOk = false;
      state.parsedValue = null;
      state.json5Features = [];
      state.error = null;
    } else {
      try {
        const res = parseJSON5(txt);
        state.parsedOk = true;
        state.parsedValue = res.value;
        state.json5Features = res.features;
        state.error = null;
        state.selectedPath = "$";
        state.selectedValue = res.value;
      } catch (err) {
        state.parsedOk = false;
        state.parsedValue = null;
        state.json5Features = [];
        state.error = {
          line: err.line || 1,
          column: err.column || 1,
          index: err.index || 0,
          message: err.message,
        };
      }
    }
    renderAll();
  }

  function getActiveFoldedLines() {
    const hidden = new Set();
    const sortedStarts = Array.from(state.foldedLines).sort((a, b) => a - b);
    for (const startLine of sortedStarts) {
      if (hidden.has(startLine)) continue;
      const range = state.foldRanges.get(startLine);
      if (!range) continue;
      for (let ln = range.startLine + 1; ln <= range.endLine; ln++) {
        hidden.add(ln);
      }
    }
    return hidden;
  }

  function renderCodeView() {
    const lines = state.rawText.split("\n");
    const totalLines = lines.length;
    const errLine = state.error ? state.error.line : -1;
    const hiddenLines = getActiveFoldedLines();
    const hasFolds = state.foldedLines.size > 0;

    el.editorStage.classList.toggle("has-folds", hasFolds);
    el.btnFoldToggleAll.textContent = hasFolds ? "全部展开" : "折叠节点";
    el.btnFoldToggleAll.classList.toggle("active", hasFolds);

    let gutterHtml = "";
    for (let ln = 1; ln <= totalLines; ln++) {
      if (hiddenLines.has(ln)) continue;
      const range = state.foldRanges.get(ln);
      const isFolded = state.foldedLines.has(ln);
      const errCls = ln === errLine ? " is-err" : "";

      let foldCtrl = '<span class="fold-gutter-spacer"></span>';
      if (range) {
        foldCtrl =
          '<button class="fold-gutter-btn' +
          (isFolded ? " is-folded" : "") +
          '" type="button" data-fold-line="' +
          ln +
          '" title="' +
          (isFolded ? "展开代码块" : "收起代码块") +
          '"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg></button>';
      }
      gutterHtml += '<div class="ln-row' + errCls + '"><span class="ln-num">' + ln + "</span>" + foldCtrl + "</div>";
    }
    el.lineGutter.innerHTML = gutterHtml;

    if (!hasFolds) {
      el.editorHighlight.innerHTML = highlightJSON5(state.rawText, state.searchQuery);
      el.lineGutter.scrollTop = el.editorTextarea.scrollTop;
    } else {
      const renderedLines = [];
      for (let ln = 1; ln <= totalLines; ln++) {
        if (hiddenLines.has(ln)) continue;
        const lineText = lines[ln - 1];
        const range = state.foldRanges.get(ln);
        if (range && state.foldedLines.has(ln)) {
          const prefixRaw = lineText.slice(0, range.openCol + 1);
          const endLineText = lines[range.endLine - 1] || "";
          const suffixRaw = endLineText.slice(range.closeCol);
          const pillHtml =
            '<button class="fold-inline-pill" type="button" data-unfold-line="' +
            ln +
            '" title="点击展开 ' +
            range.hiddenLines +
            ' 行">… ' +
            range.hiddenLines +
            " 行</button>";
          renderedLines.push(
            highlightJSON5(prefixRaw, state.searchQuery) +
              pillHtml +
              highlightJSON5(suffixRaw, state.searchQuery)
          );
        } else {
          renderedLines.push(highlightJSON5(lineText, state.searchQuery));
        }
      }
      el.editorHighlight.innerHTML = renderedLines.join("\n");
      el.lineGutter.scrollTop = el.editorHighlight.scrollTop;
    }

    if (state.error) {
      el.diagnosticBar.classList.add("visible");
      el.diagnosticText.textContent =
        "第 " + state.error.line + " 行，第 " + state.error.column + " 列：" + state.error.message;
    } else {
      el.diagnosticBar.classList.remove("visible");
    }
  }

  function toggleFoldAtLine(ln) {
    if (!state.foldRanges.has(ln)) return;
    if (state.foldedLines.has(ln)) state.foldedLines.delete(ln);
    else state.foldedLines.add(ln);
    renderCodeView();
  }

  function formatPrimitiveHtml(val) {
    if (typeof val === "string") return '<span class="tok-str">"' + escapeHtml(val) + '"</span>';
    if (typeof val === "number") return '<span class="tok-num">' + String(val) + "</span>";
    if (typeof val === "boolean") return '<span class="tok-bool">' + String(val) + "</span>";
    if (val === null) return '<span class="tok-null">null</span>';
    return escapeHtml(String(val));
  }

  function buildTreeNode(keyLabel, value, path, queryLower) {
    const isArr = Array.isArray(value);
    const isObj = value !== null && typeof value === "object" && !isArr;
    const isContainer = isArr || isObj;
    const container = document.createElement("div");

    const row = document.createElement("div");
    row.className = "tree-row";
    if (state.selectedPath === path) row.classList.add("selected");

    const valPreviewText = isContainer ? "" : String(value);
    const matched =
      queryLower &&
      !queryLower.startsWith("$") &&
      ((keyLabel !== null && String(keyLabel).toLowerCase().includes(queryLower)) ||
        (!isContainer && valPreviewText.toLowerCase().includes(queryLower)));
    if (matched) row.classList.add("is-match");

    const collapsed = state.collapsedPaths.has(path);

    const toggle = document.createElement("span");
    toggle.className = "tree-toggle" + (isContainer ? (collapsed ? " collapsed" : "") : " leaf");
    toggle.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>';
    row.appendChild(toggle);

    if (keyLabel !== null) {
      const kSpan = document.createElement("span");
      kSpan.className = "tree-key";
      kSpan.textContent = typeof keyLabel === "number" ? "[" + keyLabel + "]" : keyLabel;
      row.appendChild(kSpan);

      const cSpan = document.createElement("span");
      cSpan.className = "tree-colon";
      cSpan.textContent = ":";
      row.appendChild(cSpan);
    }

    const vSpan = document.createElement("span");
    if (isArr) {
      vSpan.innerHTML = '<span class="tok-punct">[ ]</span><span class="tree-meta">' + value.length + " 项</span>";
    } else if (isObj) {
      vSpan.innerHTML = '<span class="tok-punct">{ }</span><span class="tree-meta">' + Object.keys(value).length + " 键</span>";
    } else {
      vSpan.innerHTML = formatPrimitiveHtml(value);
    }
    row.appendChild(vSpan);

    const copyBtn = document.createElement("button");
    copyBtn.className = "tree-row-copy";
    copyBtn.type = "button";
    copyBtn.textContent = "复制";
    copyBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const serialized = typeof value === "string" ? value : JSON.stringify(value, null, state.indent);
      await writeClipboard(serialized);
      showToast("已复制节点 " + path);
    });
    row.appendChild(copyBtn);

    row.addEventListener("click", () => {
      state.selectedPath = path;
      state.selectedValue = value;
      el.treeBreadcrumb.textContent = path;
      if (isContainer) {
        if (state.collapsedPaths.has(path)) state.collapsedPaths.delete(path);
        else state.collapsedPaths.add(path);
        renderTreeView();
      } else {
        el.treeScroll.querySelectorAll(".tree-row.selected").forEach((n) => n.classList.remove("selected"));
        row.classList.add("selected");
      }
    });

    container.appendChild(row);

    if (isContainer) {
      const childrenEl = document.createElement("div");
      childrenEl.className = "tree-children" + (collapsed ? " collapsed" : "");
      if (isArr) {
        value.forEach((item, idx) => {
          childrenEl.appendChild(buildTreeNode(idx, item, path + "[" + idx + "]", queryLower));
        });
      } else {
        Object.keys(value).forEach((k) => {
          const childPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? path + "." + k : path + '["' + k + '"]';
          childrenEl.appendChild(buildTreeNode(k, value[k], childPath, queryLower));
        });
      }
      container.appendChild(childrenEl);
    }

    return container;
  }

  function renderTreeView() {
    el.treeScroll.innerHTML = "";
    if (!state.parsedOk) {
      const empty = document.createElement("div");
      empty.style.padding = "24px";
      empty.style.color = "var(--text-tertiary)";
      empty.style.fontFamily = "var(--font-sans)";
      empty.textContent = state.error
        ? "当前内容存在语法错误（第 " + state.error.line + " 行），请切回「源码」视图修正后查看树形结构。"
        : "编辑器为空，请粘贴 JSON / JSON5 内容。";
      el.treeScroll.appendChild(empty);
      return;
    }
    el.treeBreadcrumb.textContent = state.selectedPath || "$";
    el.treeScroll.appendChild(buildTreeNode(null, state.parsedValue, "$", state.searchQuery.trim().toLowerCase()));
  }

  let lastQueryExtractedText = "";
  function renderQueryBanner() {
    const q = state.searchQuery.trim();
    if (!q || !state.parsedOk) {
      el.queryBanner.classList.remove("visible");
      return;
    }
    const isExplicitPath = q.startsWith("$") || q.startsWith(".") || q.startsWith("[");
    const pathRes = evaluateJSONPath(state.parsedValue, q);
    if (pathRes.ok) {
      el.queryBanner.classList.add("visible");
      el.queryBadge.textContent = "路径命中";
      lastQueryExtractedText =
        typeof pathRes.value === "string"
          ? pathRes.value
          : JSON.stringify(pathRes.value, null, state.indent);
      el.queryPreview.textContent =
        typeof pathRes.value === "string"
          ? '"' + pathRes.value + '"'
          : JSON.stringify(pathRes.value);
      el.btnCopyQueryResult.style.display = "inline-flex";
      return;
    }
    if (isExplicitPath) {
      el.queryBanner.classList.add("visible");
      el.queryBadge.textContent = "路径查询";
      el.queryPreview.textContent = pathRes.error || "未命中路径";
      el.btnCopyQueryResult.style.display = "none";
      lastQueryExtractedText = "";
      return;
    }
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const matches = state.rawText.match(new RegExp(escaped, "gi"));
    const count = matches ? matches.length : 0;
    el.queryBanner.classList.add("visible");
    el.queryBadge.textContent = "关键词检索";
    el.queryPreview.textContent =
      count > 0 ? '找到 ' + count + ' 处匹配 "' + q + '"' : '未找到包含 "' + q + '" 的内容';
    el.btnCopyQueryResult.style.display = "none";
    lastQueryExtractedText = "";
  }

  function renderStatusBar() {
    const rawBytes = byteLength(state.rawText);
    if (!state.rawText.trim()) {
      el.statusPill.className = "status-pill json5";
      el.statusPill.textContent = "等待输入";
      el.featureTags.textContent = "支持标准 JSON 与 JSON5 注释";
      el.statBytes.innerHTML = "<strong>0 B</strong>";
      el.statNodes.innerHTML = "<strong>0</strong> 键";
      return;
    }
    if (state.parsedOk) {
      const minBytes = byteLength(JSON.stringify(state.parsedValue));
      const savedPct = rawBytes > 0 ? Math.max(0, Math.round((1 - minBytes / rawBytes) * 100)) : 0;
      if (state.json5Features.length > 0) {
        el.statusPill.className = "status-pill json5";
        el.statusPill.textContent = "✓ JSON5 兼容";
        el.featureTags.textContent = "已识别：" + state.json5Features.slice(0, 3).join(" · ");
      } else {
        el.statusPill.className = "status-pill ok";
        el.statusPill.textContent = "✓ 标准 JSON";
        el.featureTags.textContent = "RFC 8259 校验通过";
      }
      el.statBytes.innerHTML =
        "<strong>" + formatBytes(rawBytes) + "</strong> → 压缩 " + formatBytes(minBytes) + (savedPct > 0 ? " (-" + savedPct + "%)" : "");
      el.statNodes.innerHTML = "<strong>" + countKeys(state.parsedValue) + "</strong> 键";
    } else {
      el.statusPill.className = "status-pill err";
      el.statusPill.textContent = "✕ 语法错误";
      el.featureTags.textContent = "第 " + state.error.line + " 行，第 " + state.error.column + " 列";
      el.statBytes.innerHTML = "<strong>" + formatBytes(rawBytes) + "</strong>";
      el.statNodes.innerHTML = "--";
    }
  }

  function updateCursorStat() {
    const pos = el.editorTextarea.selectionStart || 0;
    const lines = state.rawText.slice(0, pos).split("\n");
    el.statCursor.textContent = "行 " + lines.length + ", 列 " + (lines[lines.length - 1].length + 1);
  }

  function renderAll() {
    renderCodeView();
    if (state.viewMode === "tree") renderTreeView();
    renderQueryBanner();
    renderStatusBar();
    updateCursorStat();
  }

  function setEditorText(newText) {
    state.rawText = newText;
    el.editorTextarea.value = newText;
    state.collapsedPaths.clear();
    state.foldedLines.clear();
    parseAndUpdate();
  }


  /* ------------------------------------------------------------
   * 8. Core Actions
   * ------------------------------------------------------------ */
  function doFormat() {
    if (!state.parsedOk) {
      showToast("存在语法错误，无法格式化", true);
      return;
    }
    const targetVal = state.autoSortOnFormat ? sortKeysDeep(state.parsedValue) : state.parsedValue;
    setEditorText(JSON.stringify(targetVal, null, state.indent));
    showToast("已按 " + indentLabel(state.indent) + (state.autoSortOnFormat ? " 格式化并排序" : " 格式化为标准 JSON"));
  }

  async function doMinifyCopy() {
    if (!state.parsedOk) {
      showToast("存在语法错误，无法压缩", true);
      return;
    }
    const minified = JSON.stringify(state.parsedValue);
    await writeClipboard(minified);
    const origB = byteLength(state.rawText);
    const minB = byteLength(minified);
    const pct = origB > 0 ? Math.max(0, Math.round((1 - minB / origB) * 100)) : 0;
    flashButtonCopied(el.btnMinifyCopy, "已压缩复制");
    showToast("已压缩并复制 · " + formatBytes(minB) + (pct > 0 ? "（节省 " + pct + "%）" : ""));
  }

  async function doEscapeCopy() {
    if (!state.parsedOk) {
      showToast("存在语法错误，无法转义", true);
      return;
    }
    const escaped = JSON.stringify(JSON.stringify(state.parsedValue));
    await writeClipboard(escaped);
    flashButtonCopied(el.btnEscapeCopy, "已转义复制");
    showToast("已转义并复制（共 " + escaped.length + " 字符）");
  }

  function doUnescape() {
    const trimmed = state.rawText.trim();
    if (!trimmed) {
      showToast("当前编辑器为空", true);
      return;
    }
    try {
      let candidate = trimmed;
      if ((candidate.startsWith('"') && candidate.endsWith('"')) || (candidate.startsWith("'") && candidate.endsWith("'"))) {
        candidate = parseJSON5(candidate).value;
      } else {
        candidate = JSON.parse('"' + candidate.replace(/"/g, '\\"').replace(/\\\\"/g, '\\"') + '"');
      }
      if (typeof candidate !== "string") {
        showToast("当前内容不是转义字符串", true);
        return;
      }
      try {
        const inner = parseJSON5(candidate);
        setEditorText(JSON.stringify(inner.value, null, state.indent));
        showToast("已去转义并按 " + indentLabel(state.indent) + " 格式化");
      } catch (_) {
        setEditorText(candidate);
        showToast("已完成字符串去转义");
      }
    } catch (_) {
      showToast("无法识别为有效的转义字符串", true);
    }
  }

  function doSortKeys() {
    if (!state.parsedOk) {
      showToast("存在语法错误，无法排序", true);
      return;
    }
    setEditorText(JSON.stringify(sortKeysDeep(state.parsedValue), null, state.indent));
    showToast("已递归按键名 A → Z 排序");
  }

  function doJavaToJson() {
    const trimmed = state.rawText.trim();
    if (!trimmed) {
      showToast("当前编辑器为空", true);
      return;
    }
    try {
      const parsed = parseJavaToString(trimmed);
      const targetVal = state.autoSortOnFormat ? sortKeysDeep(parsed) : parsed;
      setEditorText(JSON.stringify(targetVal, null, state.indent));
      showToast("已将 Java toString 转为 JSON（" + indentLabel(state.indent) + "）");
    } catch (err) {
      showToast("无法识别为 Java toString：" + (err && err.message ? err.message : "格式不支持"), true);
    }
  }

  function doToStrictJSON() {
    if (!state.parsedOk) {
      showToast("存在语法错误，无法转换", true);
      return;
    }
    setEditorText(JSON.stringify(state.parsedValue, null, state.indent));
    showToast("已移除注释并转为标准 JSON");
  }

  function doUnicodeDecode() {
    const decoded = decodeUnicodeEscapes(state.rawText);
    if (decoded === state.rawText) {
      showToast("未检测到 \\uXXXX 转义序列");
      return;
    }
    setEditorText(decoded);
    showToast("已将 Unicode 解码为中文");
  }

  function doUnicodeEncode() {
    const encoded = encodeUnicodeNonAscii(state.rawText);
    if (encoded === state.rawText) {
      showToast("未检测到非 ASCII 中文字符");
      return;
    }
    setEditorText(encoded);
    showToast("已将中文编码为 \\uXXXX");
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    const isCode = mode === "code";
    el.tabCode.classList.toggle("active", isCode);
    el.tabTree.classList.toggle("active", !isCode);
    el.tabCode.setAttribute("aria-selected", String(isCode));
    el.tabTree.setAttribute("aria-selected", String(!isCode));
    el.codeView.classList.toggle("hidden", !isCode);
    el.treeView.classList.toggle("active", !isCode);
    if (!isCode) renderTreeView();
  }

  /* ------------------------------------------------------------
   * 9. Host Input Smart Routing (JSON Payload vs Search/JSONPath)
   * ------------------------------------------------------------ */
  function looksLikeJsonPayload(text) {
    const t = text.trim();
    if (t.length < 2) return false;
    if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) return true;
    if ((t.startsWith("//") || t.startsWith("/*")) && (t.includes("{") || t.includes("["))) return true;
    if (t.startsWith('"{\\"') && t.endsWith('"')) return true;
    if (t.startsWith('"[') && t.endsWith('"') && t.includes('\\"')) return true;
    return false;
  }

  function requestClearHostInput() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "lukit:set-input", value: "" }, "*");
      }
    } catch (_) {}
  }

  function requestBlurHostInput() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "lukit:input-control", action: "blur" }, "*");
      }
    } catch (_) {}
  }

  let enterFocusTimer = null;
  let lastNonEmptyHostInputAt = 0;

  function cancelEnterFocus() {
    if (enterFocusTimer) {
      clearTimeout(enterFocusTimer);
      enterFocusTimer = null;
    }
  }

  function scheduleEnterFocus(delayMs = 60) {
    cancelEnterFocus();
    enterFocusTimer = setTimeout(() => {
      enterFocusTimer = null;
      // Only move cursor into editor when entering with empty host input
      if (Date.now() - lastNonEmptyHostInputAt < 250) return;
      if (state.settingsOpen || state.viewMode !== "code" || state.foldedLines.size > 0) return;
      if (!el || !el.editorTextarea) return;
      requestBlurHostInput();
      try { window.focus(); } catch (_) {}
      try {
        el.editorTextarea.focus({ preventScroll: true });
      } catch (_) {
        try { el.editorTextarea.focus(); } catch (__) {}
      }
    }, delayMs);
  }

  onPluginShown = () => {
    scheduleEnterFocus(60);
  };

  function updatePlaceholderForFeature() {
    if (!el || !el.editorTextarea) return;
    el.editorTextarea.placeholder = isJavaToJsonEntry()
      ? "当前为「Java转Json」入口：粘贴 Java toString() 自动转换，或直接编辑 JSON / JSON5..."
      : "在此粘贴或输入 JSON / JSON5（支持注释与尾逗号）...";
  }

  onFeatureCodeChanged = () => {
    state.lastLoadedHostPayload = "";
    updatePlaceholderForFeature();
  };

  function handleHostInput(rawValue, featureOverride) {
    if (typeof featureOverride === "string" && featureOverride.trim()) {
      setActiveFeatureCode(featureOverride);
    }
    const val = typeof rawValue === "string" ? rawValue : "";
    if (val.trim()) {
      lastNonEmptyHostInputAt = Date.now();
      cancelEnterFocus();
    }
    if (!val.trim()) {
      state.searchQuery = "";
      renderCodeView();
      if (state.viewMode === "tree") renderTreeView();
      renderQueryBanner();
      return;
    }

    const trimmed = val.trim();
    const javaEntry = isJavaToJsonEntry();
    const isJsonCandidate = looksLikeJsonPayload(val);
    const isJavaCandidate = javaEntry && looksLikeJavaToString(val);

    if (isJsonCandidate || isJavaCandidate) {
      if (val === state.lastLoadedHostPayload) return;

      // 1. Java转Json entry: convert Java toString() -> formatted JSON
      if (javaEntry && isJavaCandidate) {
        try {
          const parsedJava = parseJavaToString(trimmed);
          state.lastLoadedHostPayload = val;
          if (state.settingsOpen) setSettingsOpen(false);
          state.searchQuery = "";
          const targetVal = state.autoSortOnFormat ? sortKeysDeep(parsedJava) : parsedJava;
          setEditorText(JSON.stringify(targetVal, null, state.indent));
          requestClearHostInput();
          showToast("已将 Java toString 转为 JSON 并按 " + indentLabel(state.indent) + " 格式化");
          return;
        } catch (_) {
          // If it happens to be valid JSON entered under Java转Json, fall through to JSON5 below
        }
      }

      // 2. Standard JSON / JSON5 (and escaped JSON string)
      if (isJsonCandidate) {
        try {
          let parsed = parseJSON5(trimmed).value;
          if (typeof parsed === "string") {
            const inner = parseJSON5(parsed.trim()).value;
            if (inner && typeof inner === "object") parsed = inner;
          }
          if (parsed !== null && typeof parsed === "object") {
            state.lastLoadedHostPayload = val;
            if (state.settingsOpen) setSettingsOpen(false);
            state.searchQuery = "";
            const targetVal = state.autoSortOnFormat ? sortKeysDeep(parsed) : parsed;
            setEditorText(JSON.stringify(targetVal, null, state.indent));
            requestClearHostInput();
            showToast("已从输入框导入并按 " + indentLabel(state.indent) + " 格式化");
            return;
          }
        } catch (_) {}

        // Invalid JSON (including Java toString like [Item(id=1, name=A)] opened via Json编辑器):
        // load raw text directly so JSON5 syntax diagnostics are shown without auto-converting.
        state.lastLoadedHostPayload = val;
        if (state.settingsOpen) setSettingsOpen(false);
        state.searchQuery = "";
        setEditorText(val);
        requestClearHostInput();
        return;
      }

      // 3. Java转Json entry received malformed Java toString(): load raw text so user can inspect
      if (isJavaCandidate) {
        state.lastLoadedHostPayload = val;
        if (state.settingsOpen) setSettingsOpen(false);
        state.searchQuery = "";
        setEditorText(val);
        requestClearHostInput();
        return;
      }
    }

    if (state.settingsOpen) setSettingsOpen(false);
    state.searchQuery = val;
    renderCodeView();
    if (state.viewMode === "tree") renderTreeView();
    renderQueryBanner();
  }

  /* ------------------------------------------------------------
   * 10. Event Listeners
   * ------------------------------------------------------------ */
  el.editorTextarea.addEventListener("input", () => {
    state.rawText = el.editorTextarea.value;
    parseAndUpdate();
  });

  el.editorTextarea.addEventListener("scroll", () => {
    el.editorHighlight.scrollTop = el.editorTextarea.scrollTop;
    el.editorHighlight.scrollLeft = el.editorTextarea.scrollLeft;
    el.lineGutter.scrollTop = el.editorTextarea.scrollTop;
  });

  el.editorHighlight.addEventListener("scroll", () => {
    if (state.foldedLines.size > 0) {
      el.lineGutter.scrollTop = el.editorHighlight.scrollTop;
    }
  });

  el.lineGutter.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-fold-line]");
    if (!btn) return;
    toggleFoldAtLine(Number(btn.getAttribute("data-fold-line")));
  });

  el.editorHighlight.addEventListener("click", (e) => {
    const pill = e.target.closest("[data-unfold-line]");
    if (pill) toggleFoldAtLine(Number(pill.getAttribute("data-unfold-line")));
  });

  el.editorHighlight.addEventListener("dblclick", (e) => {
    if (e.target.closest("[data-unfold-line]")) return;
    if (state.foldedLines.size > 0) {
      state.foldedLines.clear();
      renderCodeView();
      el.editorTextarea.focus();
      showToast("已展开折叠节点，进入直接编辑");
    }
  });

  el.btnFoldToggleAll.addEventListener("click", () => {
    if (state.foldedLines.size > 0) {
      state.foldedLines.clear();
      renderCodeView();
      return;
    }
    const allStarts = Array.from(state.foldRanges.keys()).sort((a, b) => a - b);
    if (allStarts.length === 0) {
      showToast("当前源码中没有可折叠的多行对象或数组");
      return;
    }
    const nested = allStarts.filter((ln) => ln > 1);
    (nested.length > 0 ? nested : allStarts).forEach((ln) => state.foldedLines.add(ln));
    renderCodeView();
  });

  el.editorTextarea.addEventListener("click", updateCursorStat);
  el.editorTextarea.addEventListener("keyup", updateCursorStat);

  el.editorTextarea.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = el.editorTextarea.selectionStart;
      const end = el.editorTextarea.selectionEnd;
      const pad = state.indent === "\t" ? "\t" : " ".repeat(state.indent);
      const val = el.editorTextarea.value;
      el.editorTextarea.value = val.slice(0, start) + pad + val.slice(end);
      el.editorTextarea.selectionStart = el.editorTextarea.selectionEnd = start + pad.length;
      state.rawText = el.editorTextarea.value;
      parseAndUpdate();
    }
  });

  el.btnCopyQueryResult.addEventListener("click", async () => {
    if (!lastQueryExtractedText) return;
    await writeClipboard(lastQueryExtractedText);
    showToast("已复制 JSONPath 提取结果");
  });

  el.btnOpenSettings.addEventListener("click", () => setSettingsOpen(true));
  el.statIndentBtn.addEventListener("click", () => setSettingsOpen(true));
  el.btnBackFromSettings.addEventListener("click", () => setSettingsOpen(false));

  el.indentBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = btn.getAttribute("data-indent");
      state.indent = v === "tab" ? "\t" : Number(v);
      persistSettings();
      syncSettingsUI();
      if (state.parsedOk && state.json5Features.length === 0) {
        setEditorText(JSON.stringify(state.parsedValue, null, state.indent));
      }
      showToast("默认缩进已设为 " + indentLabel(state.indent));
    });
  });

  el.toggleWordWrap.addEventListener("click", () => {
    state.wordWrap = !state.wordWrap;
    persistSettings();
    syncSettingsUI();
  });


  el.toggleAutoSort.addEventListener("click", () => {
    state.autoSortOnFormat = !state.autoSortOnFormat;
    persistSettings();
    syncSettingsUI();
  });

  el.tabCode.addEventListener("click", () => setViewMode("code"));
  el.tabTree.addEventListener("click", () => setViewMode("tree"));

  el.btnFormat.addEventListener("click", doFormat);
  el.btnMinifyCopy.addEventListener("click", doMinifyCopy);
  el.btnEscapeCopy.addEventListener("click", doEscapeCopy);
  el.btnUnescape.addEventListener("click", doUnescape);

  el.btnMore.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = !el.moreMenu.classList.contains("open");
    el.moreMenu.classList.toggle("open", willOpen);
    el.btnMore.setAttribute("aria-expanded", String(willOpen));
  });
  document.addEventListener("click", (e) => {
    if (!el.moreMenu.contains(e.target) && e.target !== el.btnMore) closePopover();
  });

  el.actSortKeys.addEventListener("click", () => { closePopover(); doSortKeys(); });
  el.actToStrict.addEventListener("click", () => { closePopover(); doToStrictJSON(); });
  el.actJavaToJson.addEventListener("click", () => { closePopover(); doJavaToJson(); });
  el.actUnicodeDecode.addEventListener("click", () => { closePopover(); doUnicodeDecode(); });
  el.actUnicodeEncode.addEventListener("click", () => { closePopover(); doUnicodeEncode(); });
  el.actPasteClipboard.addEventListener("click", async () => {
    closePopover();
    const txt = await readClipboard();
    if (!txt) {
      showToast("剪贴板中没有文本内容", true);
      return;
    }
    setEditorText(txt);
    showToast("已粘贴剪贴板内容");
  });
  el.actClear.addEventListener("click", () => {
    closePopover();
    setEditorText("");
    el.editorTextarea.focus();
    showToast("已清空编辑器");
  });

  el.btnToggleWrap.addEventListener("click", () => {
    state.wordWrap = !state.wordWrap;
    persistSettings();
    syncSettingsUI();
  });

  el.btnCopyRaw.addEventListener("click", async () => {
    if (!state.rawText) return;
    await writeClipboard(state.rawText);
    showToast("已复制当前编辑器内容");
  });

  el.btnJumpError.addEventListener("click", () => {
    if (!state.error) return;
    state.foldedLines.clear();
    setViewMode("code");
    renderCodeView();
    el.editorTextarea.focus();
    const idx = Math.min(state.error.index, state.rawText.length);
    el.editorTextarea.setSelectionRange(idx, Math.min(idx + 1, state.rawText.length));
    const targetTop = Math.max(0, (state.error.line - 4) * 20);
    el.editorTextarea.scrollTop = targetTop;
    el.editorHighlight.scrollTop = targetTop;
    el.lineGutter.scrollTop = targetTop;
    updateCursorStat();
  });

  el.btnCopyPath.addEventListener("click", async () => {
    await writeClipboard(state.selectedPath || "$");
    showToast("已复制路径：" + (state.selectedPath || "$"));
  });

  el.btnCopyNode.addEventListener("click", async () => {
    if (!state.parsedOk) return;
    const val = state.selectedValue !== undefined ? state.selectedValue : state.parsedValue;
    const txt = typeof val === "string" ? val : JSON.stringify(val, null, state.indent);
    await writeClipboard(txt);
    showToast("已复制节点值");
  });

  el.btnExpandAll.addEventListener("click", () => {
    state.collapsedPaths.clear();
    renderTreeView();
  });

  el.btnCollapseAll.addEventListener("click", () => {
    if (!state.parsedOk) return;
    state.collapsedPaths.clear();
    function collectPaths(val, path) {
      if (Array.isArray(val)) {
        if (path !== "$") state.collapsedPaths.add(path);
        val.forEach((item, idx) => collectPaths(item, path + "[" + idx + "]"));
      } else if (val && typeof val === "object") {
        if (path !== "$") state.collapsedPaths.add(path);
        Object.keys(val).forEach((k) => {
          const cp = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? path + "." + k : path + '["' + k + '"]';
          collectPaths(val[k], cp);
        });
      }
    }
    collectPaths(state.parsedValue, "$");
    renderTreeView();
  });


  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (el.moreMenu.classList.contains("open")) {
        closePopover();
        return;
      }
      if (state.settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (lukit && typeof lukit.escape === "function") {
        lukit.escape();
      }
      return;
    }
    if (!state.settingsOpen && (e.ctrlKey || e.metaKey) && e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === "f") { e.preventDefault(); doFormat(); }
      else if (k === "m") { e.preventDefault(); doMinifyCopy(); }
      else if (k === "e") { e.preventDefault(); doEscapeCopy(); }
    }
  });

  /* ------------------------------------------------------------
   * 11. Lukit Route & Input Subscriptions + Boot
   * ------------------------------------------------------------ */
  if (lukit) {
    lukit.onInput((value) => handleHostInput(value));
    lukit.onRouteChange((ev) => {
      if (ev && (ev.route === "settings" || ev.pageId === "settings")) {
        setSettingsOpen(true);
      } else {
        setSettingsOpen(false);
      }
    });
  }

  // Expose minimal hook for screenshot harness & debugging
  window.__LUKIT_JSON_EDITOR__ = {
    setEditorText,
    setViewMode,
    setSettingsOpen,
    setActiveFeatureCode,
    getActiveFeatureCode: () => activeFeatureCode,
    toggleFoldAtLine,
    handleHostInput,
    doMinifyCopy,
    applyThemePayload,
  };

  updatePlaceholderForFeature();
  syncSettingsUI();
  initHostTheme();
  hydrateSyncedSettings();
  parseAndUpdate();
  scheduleEnterFocus(60);
})();
