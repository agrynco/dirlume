import { LanguageSupport, StreamLanguage } from "@codemirror/language";

type BatchState = { commandStart: boolean; quoted: boolean };

const variable = /^(?:%%(?:~[fdpnxsatz]*)?[a-z]|%(?:~[fdpnxsatz]*(?:\$\w+:)?\d|[0-9*]|[^%\r\n]+%)|![^!\r\n]+!)/i;
const keywords = /^(?:break|call|cd|chdir|cls|copy|defined|del|dir|do|echo|else|endlocal|equ|erase|errorlevel|exist|exit|for|geq|goto|gtr|if|in|leq|lss|md|mkdir|move|neq|not|path|pause|popd|pushd|rd|ren|rename|rmdir|set|setlocal|shift|start|type)$/i;

export const windowsBatchSyntax = new LanguageSupport(StreamLanguage.define<BatchState>({
  name: "windows-batch",
  startState: () => ({ commandStart: true, quoted: false }),
  token(stream, state) {
    if (stream.sol()) {
      state.commandStart = true;
      state.quoted = false;
    }
    if (!state.quoted) {
      if (stream.eatSpace()) return null;
      if (state.commandStart && stream.match(/^(?:::|rem(?=\s|$))/i)) {
        stream.skipToEnd();
        return "comment";
      }
      if (state.commandStart && stream.eat("@")) return "operator";
      if (state.commandStart && stream.match(/^:[^\s:]+/)) {
        state.commandStart = false;
        return "labelName";
      }
      const separator = stream.eat(/[&|()]/);
      if (separator) {
        state.commandStart = separator !== ")";
        return "operator";
      }
      state.commandStart = false;
    }

    if (stream.match(variable)) return "propertyName";
    if (!state.quoted && stream.eat('"')) state.quoted = true;
    if (state.quoted) {
      while (!stream.eol() && !stream.match(variable, false)) {
        if (stream.next() === '"') {
          state.quoted = false;
          break;
        }
      }
      return "string";
    }

    if (stream.match(/^\^.?/)) return "escape";
    if (stream.match(/^[a-z][\w-]*/i)) return keywords.test(stream.current()) ? "keyword" : null;
    if (stream.match(/^\d+/)) return "number";
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: "rem" } },
}));
