// Answer checking for whole-word typing.

// German words that go before the word being learned.
const LEADING_WORD = /^(?:der|die|das|den|dem|des|ein|eine|einen|einem|einer|eines|sich) (?=\S)/;

// Splits "a; b" and "a / b", but not inside brackets. "der Arzt/die Ärztin" is
// split because both sides have two words; "der/die Angestellte" is not.
function splitAlternatives(cell) {
  const splitOutsideBrackets = (text, separator) => {
    const parts = [""];
    let depth = 0;
    for (const character of text) {
      if (character === "(") {
        depth += 1;
      } else if (character === ")") {
        depth = Math.max(0, depth - 1);
      }
      if (character === separator && depth === 0) {
        parts.push("");
      } else {
        parts[parts.length - 1] += character;
      }
    }
    return parts;
  };
  const countWords = (text) => text.trim().split(/\s+/).length;

  const alternatives = splitOutsideBrackets(cell, ";").flatMap((part) => {
    const pieces = splitOutsideBrackets(part, "/");
    const spaced = pieces.every(
      (piece, index) =>
        (index === 0 || /^\s/.test(piece)) && (index === pieces.length - 1 || /\s$/.test(piece))
    );
    const sameLength = pieces.every((piece) => countWords(piece) === countWords(pieces[0]));
    return spaced || sameLength ? pieces : [part];
  });

  const filled = alternatives.map((text) => text.trim()).filter(Boolean);
  return filled.length ? filled : [cell];
}

function removeBracketed(text) {
  return text.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
}

function toMatchKey(text) {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.,;!?…]+$/, "")
    // "the apple" and "apple", or "to go" and "go", are equally good.
    .replace(/^(?:the|an?|to) (?=\S)/, "");
}

// Every accepted spelling, as a list of { key, text }.
function getAcceptedForms(cells) {
  return cells
    .flatMap((cell) => [cell, ...splitAlternatives(cell)])
    .flatMap((text) => [text, removeBracketed(text), text.replace(/[()]/g, "")])
    .map((text) => ({ key: toMatchKey(text), text: text.trim() }))
    .filter(({ key }) => key);
}

function getLeadingWord(key) {
  return key.match(LEADING_WORD)?.[0].trim() ?? "";
}

function describeLeadingWord(userKey, form) {
  const used = getLeadingWord(userKey);
  const expected = getLeadingWord(form.key);
  if (!expected) {
    return `Your list has it without "${used}".`;
  }
  return used ? `It's ${form.text}, not ${used}.` : `Don't forget "${expected}": ${form.text}.`;
}

// The text that letter hints spell out.
function getHintTarget(cell) {
  const [first] = splitAlternatives(cell);
  return removeBracketed(first) || first;
}

// Number of missing, extra, wrong or swapped letters.
function countTypos(a, b) {
  const rows = [Array.from({ length: b.length + 1 }, (_, index) => index)];
  for (let i = 1; i <= a.length; i += 1) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

function foldUmlauts(text) {
  return text.replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss");
}

// Returns { verdict: "correct" | "almost" | "incorrect", hint, shownAnswer },
// where shownAnswer is the answer text the hint already contains, if any.
function matchWholeWord(userAnswer, cells) {
  const userKey = toMatchKey(userAnswer);
  const accepted = getAcceptedForms(cells);
  if (!userKey) {
    return { verdict: "incorrect", hint: "" };
  }
  if (accepted.some(({ key }) => key === userKey)) {
    return { verdict: "correct", hint: "" };
  }

  const userWord = userKey.replace(LEADING_WORD, "");
  const words = accepted.map(({ key }) => key.replace(LEADING_WORD, ""));
  const sameWord = accepted[words.indexOf(userWord)];
  if (sameWord) {
    return {
      verdict: "almost",
      hint: describeLeadingWord(userKey, sameWord),
      shownAnswer: getLeadingWord(sameWord.key) ? sameWord.text : undefined,
    };
  }
  const isClose = words.some((word) => {
    const allowed = word.length >= 8 ? 2 : word.length >= 4 ? 1 : 0;
    return foldUmlauts(word) === foldUmlauts(userWord) || countTypos(word, userWord) <= allowed;
  });
  return isClose
    ? { verdict: "almost", hint: "Check the spelling." }
    : { verdict: "incorrect", hint: "" };
}

// Letters such as ä or ß that occur in the answers and may be missing on a keyboard.
function getSpecialLetters(answers) {
  const letters = new Set(
    answers.join("").normalize("NFC").toLowerCase().match(/(?![a-z])\p{Script=Latin}/gu) ?? []
  );
  if ([..."äöüß"].some((letter) => letters.has(letter))) {
    [..."äöüß"].forEach((letter) => letters.add(letter));
  }
  // Alphabetical, with ß last as on a German keyboard row: ä ö ü ß.
  return [...letters]
    .sort((a, b) => (a === "ß") - (b === "ß") || a.localeCompare(b, "de"))
    .slice(0, 20);
}
