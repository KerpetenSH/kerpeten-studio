import { type Child, h } from "../core/dom.ts";

const TOKENS = /\/\/.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\b(?:async|await|break|case|catch|class|const|continue|def|else|enum|export|extends|false|final|for|from|fun|func|function|if|implements|import|in|interface|let|new|null|override|private|protected|public|readonly|return|static|struct|switch|this|throw|true|try|type|undefined|val|var|void|while|yield)\b|\b\d+(?:\.\d+)?\b|\b[a-zA-Z_$][\w$]*(?=\()/g;

export function codeText(text: string): Child {
  if (text.length > 800) return text;

  const parts: Child[] = [];
  let cursor = 0;

  for (const match of text.matchAll(TOKENS)) {
    const token = match[0];
    const kind = token.startsWith("//") ? "comment" : /^["'`]/.test(token) ? "literal"
      : /^\d/.test(token) ? "number" : text[match.index + token.length] === "(" ? "call" : "keyword";

    if (cursor < match.index) parts.push(text.slice(cursor, match.index));
    parts.push(h("span", { className: `syntax-${kind}` }, token));
    cursor = match.index + token.length;
  }

  if (!cursor) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));

  return parts;
}
