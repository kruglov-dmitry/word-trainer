const screens = {
  setup: document.querySelector("#screen-setup"),
  exercise: document.querySelector("#screen-exercise"),
  results: document.querySelector("#screen-results"),
};

const MULTIPLE_CHOICE_COUNT = 5;
const PREVIEW_COUNT = 3;
const MODE_LABELS = {
  "multiple-choice": "Multiple choice",
  word: "Whole word",
  typing: "Letter by letter",
};
const WORD_COUNTS = [10, 20, 50];
// GitHub Pages sites of one user share an origin, so keys need a prefix.
const STORAGE_PREFIX = "word-trainer:v1:";
const SPACED_SEPARATOR = /\s+(?:->|[-–—=→])\s+/;

const state = {
  dataset: [],
  datasetMeta: {
    sourceLabel: "No file loaded yet",
    validLines: 0,
    invalidLines: 0,
    duplicateLines: 0,
    invalidExamples: [],
  },
  setup: {
    direction: "direct",
    answerMode: "multiple-choice",
    wordCount: 10,
  },
  pasteText: "",
  session: null,
};

const announcer = document.querySelector("#announcer");

// How long a correct choice stays on screen before the next word appears.
const AUTO_ADVANCE_MS = 1000;
const AUTO_ADVANCE_LONG_MS = 2500;
// Taps this soon after a screen change were meant for the previous screen.
const TAP_GUARD_MS = 300;
let autoAdvanceTimer = null;
let ignoreChoiceTapsUntil = 0;

let typingInputs = [];
// The letter box that "Show a letter" applies to.
let activeSlot = null;

function readStored(key) {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_PREFIX + key));
  } catch {
    return null;
  }
}

function writeStored(key, value) {
  try {
    // Remove first so a failed write never leaves outdated data behind.
    localStorage.removeItem(STORAGE_PREFIX + key);
    if (value !== null) {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    }
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function shuffle(items) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
}

function cleanCell(value) {
  return value.replace(/\s+/g, " ").trim();
}

function splitCsvLine(line, delimiter) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quoted && character === '"' && line[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (character === '"' && (quoted || !cell.trim())) {
      quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      cells.push(cell);
      cell = "";
    } else {
      cell += character;
    }
  }
  cells.push(cell);
  return cells;
}

// Commas and semicolons are common inside translations, so they only count as
// separators in .csv files or when every line splits into exactly two values.
function detectCsvDelimiter(lines, isCsv) {
  const filled = lines.filter((line) => line.trim());
  if (!filled.length) {
    return null;
  }
  if (isCsv) {
    return splitCsvLine(filled[0], ";").length > 1 ? ";" : ",";
  }
  if (filled.some((line) => line.includes("\t") || SPACED_SEPARATOR.test(line))) {
    return null;
  }
  return (
    [";", ","].find((delimiter) =>
      filled.every((line) => {
        const cells = splitCsvLine(line, delimiter);
        return cells.length === 2 && cells.every((cell) => cell.trim());
      })
    ) ?? null
  );
}

function splitPair(line, csvDelimiter) {
  const toPair = (cells) => {
    const [first = "", second = ""] = cells.map(cleanCell);
    return first && second ? [first, second] : null;
  };

  const tabPair = toPair(line.split("\t"));
  if (tabPair) {
    return tabPair;
  }
  if (csvDelimiter) {
    return toPair(splitCsvLine(line, csvDelimiter));
  }
  // More than one separator is ambiguous, so such lines are skipped.
  const cells = line.trim().split(SPACED_SEPARATOR);
  return cells.length === 2 ? toPair(cells) : null;
}

function parseDataset(text, sourceLabel, isCsv = false) {
  // NFC keeps umlauts as single characters, whichever way the file encodes them.
  const lines = text.normalize("NFC").split(/\r\n|\r|\n/);
  const csvDelimiter = detectCsvDelimiter(lines, isCsv);
  const entries = [];
  const invalidExamples = [];
  const seen = new Set();
  let invalidLines = 0;
  let duplicateLines = 0;

  lines.forEach((rawLine, index) => {
    if (!rawLine.trim()) {
      return;
    }

    const pair = splitPair(rawLine, csvDelimiter);
    if (!pair) {
      invalidLines += 1;
      if (invalidExamples.length < 5) {
        invalidExamples.push(`Line ${index + 1}: ${rawLine.trim()}`);
      }
      return;
    }

    const key = pair.join("\t");
    if (seen.has(key)) {
      duplicateLines += 1;
      return;
    }
    seen.add(key);

    const [first, second] = pair;
    entries.push({ first, second });
  });

  return {
    entries,
    meta: {
      sourceLabel,
      validLines: entries.length,
      invalidLines,
      duplicateLines,
      invalidExamples,
    },
  };
}

function isRoundOpen() {
  return !screens.exercise.classList.contains("hidden");
}

function showScreen(screenName) {
  clearTimeout(autoAdvanceTimer);
  autoAdvanceTimer = null;
  Object.entries(screens).forEach(([name, element]) => {
    element.classList.toggle("hidden", name !== screenName);
  });
  window.scrollTo(0, 0);

  // A round has its own history entry, so a phone's Back button ends the round
  // instead of leaving the app.
  const inRoundEntry = Boolean(history.state?.round);
  if (screenName === "exercise" && !inRoundEntry) {
    history.pushState({ round: true }, "");
  } else if (screenName !== "exercise" && inRoundEntry) {
    history.back();
  }
}

function normalizeForComparison(value) {
  return value.normalize("NFC").toLowerCase();
}

function getCurrentItem() {
  if (!state.session) {
    return null;
  }
  return state.session.items[state.session.currentIndex] ?? null;
}

function buildPairs(entries, direction) {
  return entries.map((entry) => {
    const prompt = direction === "direct" ? entry.first : entry.second;
    const answer = direction === "direct" ? entry.second : entry.first;
    return {
      prompt,
      answer,
      promptKey: normalizeForComparison(prompt),
      answerKey: normalizeForComparison(answer),
    };
  });
}

function buildPromptItem(pair, allPairs) {
  // The same prompt can occur with several translations; all of them are right.
  const usedKeys = new Set([pair.answerKey]);
  const otherAnswers = [];
  allPairs.forEach((other) => {
    if (other.promptKey === pair.promptKey && !usedKeys.has(other.answerKey)) {
      usedKeys.add(other.answerKey);
      otherAnswers.push(other.answer);
    }
  });

  const distractors = [];
  for (const other of shuffle(allPairs)) {
    if (distractors.length === MULTIPLE_CHOICE_COUNT - 1) {
      break;
    }
    if (!usedKeys.has(other.answerKey)) {
      usedKeys.add(other.answerKey);
      distractors.push(other.answer);
    }
  }

  return {
    prompt: pair.prompt,
    answer: pair.answer,
    otherAnswers,
    choices: shuffle([pair.answer, ...distractors]),
    revealedPositions: [],
    evaluation: null,
  };
}

function startSession() {
  const { wordCount } = state.setup;
  const count = wordCount === "all" ? state.dataset.length : Math.min(Number(wordCount), state.dataset.length);
  const pairs = buildPairs(state.dataset, state.setup.direction);
  const sample = shuffle(pairs).slice(0, count);

  beginSession(
    { ...state.setup, specialLetters: getSpecialLetters(pairs.map((pair) => pair.answer)) },
    sample.map((pair) => buildPromptItem(pair, pairs))
  );
}

function getItemsToRetry() {
  return state.session.items.filter(
    (item) => !item.evaluation?.isCorrect || item.revealedPositions.length > 0
  );
}

function startRetrySession() {
  const items = getItemsToRetry().map((item) => ({
    ...item,
    choices: shuffle(item.choices),
    revealedPositions: [],
    evaluation: null,
  }));
  beginSession(state.session.config, shuffle(items));
}

function beginSession(config, items) {
  state.session = {
    config,
    items,
    currentIndex: 0,
    selectedChoice: null,
    typingValue: [],
    typedText: "",
    feedback: null,
    correctCount: 0,
    hintedCount: 0,
    revealCount: 0,
    mistakes: [],
    remaining: [],
  };

  writeStored("typed", null);
  initializeTypingState();
  // Show first: a hidden input cannot take focus.
  showScreen("exercise");
  renderExerciseScreen();
}

// Shows results for the words answered so far; the rest can be continued later.
function endSession() {
  const { session } = state;
  const answered = session.items.filter((item) => item.evaluation);
  if (!answered.length) {
    returnToSetup();
    return;
  }
  session.remaining = session.items.filter((item) => !item.evaluation);
  session.items = answered;
  session.currentIndex = answered.length;
  renderResultsScreen();
  showScreen("results");
}

function continueSession() {
  const { session } = state;
  session.items = [...session.items, ...session.remaining];
  session.remaining = [];
  initializeTypingState();
  showScreen("exercise");
  renderExerciseScreen();
}

function returnToSetup() {
  state.session = null;
  renderSetupScreen();
  showScreen("setup");
}

function initializeTypingState() {
  if (!state.session) {
    return;
  }
  const currentItem = getCurrentItem();
  if (!currentItem) {
    return;
  }

  state.session.selectedChoice = null;
  state.session.feedback = null;
  state.session.typedText = "";
  state.session.typingValue = currentItem.answer.split("").map((character) => {
    if (character === " ") {
      return " ";
    }
    return "";
  });
  typingInputs = [];
  activeSlot = null;
}

function loadWords(text, sourceLabel, { isCsv = false, pasteText = "", isSample = false } = {}) {
  state.pasteText = pasteText;

  if (text.includes("\uFFFD")) {
    renderSetupScreen({
      type: "error",
      message: `${sourceLabel} is not saved as UTF-8 text. Save it as UTF-8 and try again.`,
    });
    return;
  }

  const parsed = parseDataset(text, sourceLabel, isCsv);
  if (!parsed.entries.length) {
    // Keep whatever list was loaded before.
    renderSetupScreen({
      type: "error",
      message: `No word pairs found in ${sourceLabel}. Put one pair on each line, for example: der Apfel = the apple`,
    });
    return;
  }

  state.dataset = parsed.entries;
  state.datasetMeta = { ...parsed.meta, isSample };
  state.pasteText = "";
  const saved = writeStored("list", { entries: state.dataset, meta: state.datasetMeta });
  renderSetupScreen(
    saved
      ? null
      : {
          type: "warning",
          message: "This browser could not save the list. You can train now, but it will be gone after a refresh.",
        }
  );
}

function renderListSources() {
  const buttonStyle = state.dataset.length ? "button-secondary" : "button-primary";
  return `
    <div class="button-row">
      <button type="button" class="button ${buttonStyle}" id="paste-toggle" aria-expanded="${Boolean(state.pasteText)}" aria-controls="paste-panel">Paste words</button>
      <label class="button ${buttonStyle} file-button">
        Upload a file
        <input id="upload-file" type="file" class="visually-hidden" accept=".txt,.tsv,.csv,text/plain,text/csv,text/tab-separated-values" />
      </label>
    </div>

    <div id="paste-panel" ${state.pasteText ? "" : "hidden"}>
      <textarea id="paste-text" rows="5" aria-label="Words to paste" placeholder="der Apfel = the apple">${escapeHtml(state.pasteText)}</textarea>
      <button type="button" class="button button-primary" id="paste-button">Use these words</button>
    </div>

    <p class="help-text">One pair per line: <code>word - translation</code>, <code>word = translation</code> or separated by a tab.</p>

    <div class="sample-row">
      <span class="help-text">Samples:</span>
      ${SAMPLE_LISTS.map(
        (sample, index) =>
          `<button type="button" class="chip-button" data-sample-index="${index}">${escapeHtml(sample.label)}</button>`
      ).join("")}
    </div>
  `;
}

function renderListCard() {
  const { sourceLabel, validLines, invalidLines, duplicateLines, invalidExamples } = state.datasetMeta;
  const counts = [
    `${validLines} word pairs`,
    duplicateLines ? `${duplicateLines} duplicates removed` : "",
    invalidLines ? `${invalidLines} lines skipped` : "",
  ].filter(Boolean);

  return `
    <details class="list-card" ${state.pasteText ? "open" : ""}>
      <summary>
        <span class="list-name">
          <strong>${escapeHtml(sourceLabel)}</strong>
          <span class="help-text">${counts.join(", ")}</span>
        </span>
        <span class="list-change">Change</span>
      </summary>
      <div class="list-sources">
        ${renderListSources()}
        <div>
          <p class="help-text">First words in this list:</p>
          <ul class="preview-list">
            ${state.dataset
              .slice(0, PREVIEW_COUNT)
              .map((entry) => `<li>${escapeHtml(entry.first)} → ${escapeHtml(entry.second)}</li>`)
              .join("")}
          </ul>
        </div>
        ${
          invalidExamples.length
            ? `
              <details>
                <summary>Examples of skipped lines</summary>
                ${invalidExamples.map((line) => escapeHtml(line)).join("<br />")}
              </details>
            `
            : ""
        }
        <button type="button" class="link-button" id="remove-list-button">Remove list</button>
      </div>
    </details>
  `;
}

function renderOptions(name, legend, options, selected, className = "") {
  return `
    <fieldset class="option-group ${className}">
      <legend>${legend}</legend>
      <div class="options">
        ${options
          .map(
            ({ value, label }) => `
              <label class="option">
                <input type="radio" class="visually-hidden" name="${name}" value="${value}" ${value === selected ? "checked" : ""} />
                <span>${escapeHtml(label)}</span>
              </label>
            `
          )
          .join("")}
      </div>
    </fieldset>
  `;
}

// A pair short enough to show both directions in full on a phone.
function getExamplePair() {
  const length = (entry) => Math.max(entry.first.length, entry.second.length);
  return (
    state.dataset.find((entry) => length(entry) >= 4 && length(entry) <= 12) ??
    state.dataset.reduce((best, entry) => (length(entry) < length(best) ? entry : best))
  );
}

function renderSettings() {
  const total = state.dataset.length;
  const example = getExamplePair();
  const counts = WORD_COUNTS.filter((count) => count < total);
  // A saved choice that does not fit this list falls back to the closest option.
  const selectedCount = counts.includes(Number(state.setup.wordCount))
    ? String(state.setup.wordCount)
    : state.setup.wordCount === "all" || state.setup.wordCount >= total
      ? "all"
      : String(counts[0]);
  state.setup.wordCount = selectedCount === "all" ? state.setup.wordCount : Number(selectedCount);

  return `
    <form id="setup-form">
      ${renderOptions(
        "direction",
        "Direction",
        [
          { value: "direct", label: `${example.first} → ${example.second}` },
          { value: "backward", label: `${example.second} → ${example.first}` },
        ],
        state.setup.direction,
        "is-stacked"
      )}
      ${renderOptions(
        "answerMode",
        "How to answer",
        Object.entries(MODE_LABELS).map(([value, label]) => ({ value, label })),
        state.setup.answerMode
      )}
      ${renderOptions(
        "wordCount",
        "Words per round",
        [
          ...counts.map((count) => ({ value: String(count), label: String(count) })),
          { value: "all", label: `All ${total}` },
        ],
        selectedCount
      )}
      <div class="action-bar is-sticky">
        <button type="submit" class="button button-primary">Start</button>
      </div>
    </form>
  `;
}

function renderSetupScreen(status = null) {
  writeStored("session", null);
  const hasDataset = state.dataset.length > 0;

  screens.setup.innerHTML = `
    <h1 class="screen-title">Word Trainer</h1>
    ${status ? `<div class="status-banner ${status.type}" role="alert">${escapeHtml(status.message)}</div>` : ""}
    ${
      hasDataset
        ? `${renderListCard()}${renderSettings()}`
        : `
          <p class="help-text">Practise your own word list. Your words stay in this browser.</p>
          <div class="list-sources">${renderListSources()}</div>
        `
    }
  `;

  bindListSourceEvents();
  if (!hasDataset) {
    return;
  }

  const form = screens.setup.querySelector("#setup-form");
  form.addEventListener("change", (event) => {
    const { name, value } = event.target;
    state.setup[name] = name === "wordCount" && value !== "all" ? Number(value) : value;
    writeStored("setup", state.setup);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    startSession();
  });

  screens.setup.querySelector("#remove-list-button").addEventListener("click", () => {
    const { sourceLabel, validLines } = state.datasetMeta;
    if (!confirm(`Remove "${sourceLabel}" (${validLines} word pairs) from this browser?`)) {
      return;
    }
    state.dataset = [];
    writeStored("list", null);
    renderSetupScreen();
  });
}

function bindListSourceEvents() {
  const uploadInput = screens.setup.querySelector("#upload-file");
  const pasteInput = screens.setup.querySelector("#paste-text");

  uploadInput.addEventListener("change", async () => {
    const file = uploadInput.files?.[0];
    if (!file) {
      return;
    }
    try {
      loadWords(await file.text(), file.name, { isCsv: /\.csv$/i.test(file.name) });
    } catch {
      renderSetupScreen({ type: "error", message: `Could not read ${file.name}.` });
    }
  });

  const pasteToggle = screens.setup.querySelector("#paste-toggle");
  pasteToggle.addEventListener("click", () => {
    const panel = screens.setup.querySelector("#paste-panel");
    panel.hidden = !panel.hidden;
    pasteToggle.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      pasteInput.focus();
    }
  });

  screens.setup.querySelector("#paste-button").addEventListener("click", () => {
    loadWords(pasteInput.value, "Pasted words", { pasteText: pasteInput.value });
  });

  screens.setup.querySelectorAll("[data-sample-index]").forEach((button) => {
    button.addEventListener("click", () => {
      const sample = SAMPLE_LISTS[Number(button.dataset.sampleIndex)];
      const { sourceLabel, isSample } = state.datasetMeta;
      const replacesOwnList = state.dataset.length > 0 && !isSample;
      if (replacesOwnList && !confirm(`Replace "${sourceLabel}" with the sample list?`)) {
        return;
      }
      loadWords(sample.text, `Sample: ${sample.label}`, { isSample: true });
    });
  });
}

function renderExerciseScreen() {
  const item = getCurrentItem();
  if (!item) {
    renderResultsScreen();
    showScreen("results");
    return;
  }

  writeStored("session", state.session);
  const { items, currentIndex, feedback } = state.session;
  const { answerMode } = state.session.config;
  const isChoiceMode = answerMode === "multiple-choice";
  const validated = Boolean(item.evaluation);
  const answeredCount = currentIndex + (validated ? 1 : 0);
  const isLast = currentIndex + 1 === items.length;

  let answerHtml = renderWordMarkup(item, validated);
  if (isChoiceMode) {
    answerHtml = renderChoiceMarkup(item, validated);
  } else if (answerMode === "typing") {
    answerHtml = renderTypingMarkup(item, validated);
  }

  let buttonHtml = "";
  if (validated) {
    buttonHtml = `<button type="button" class="button button-primary" id="next-button">${isLast ? "See results" : "Next word"}</button>`;
  } else if (!isChoiceMode) {
    buttonHtml = `<button type="button" class="button button-primary" id="validate-button" ${canValidate() ? "" : "disabled"}>Check</button>`;
  }

  screens.exercise.innerHTML = `
    <div class="exercise ${isChoiceMode ? "is-choice" : ""}">
      <div class="top-bar">
        <button type="button" class="end-button" id="end-button">✕ End</button>
        <div class="progress" aria-hidden="true">
          <div style="width: ${(answeredCount / items.length) * 100}%"></div>
        </div>
        <span class="progress-count">${currentIndex + 1} / ${items.length}</span>
      </div>

      <h1 class="prompt-word">${escapeHtml(item.prompt)}</h1>
      ${answerHtml}

      <div class="action-bar ${isChoiceMode && validated ? "is-sticky" : ""}">
        ${feedback ? `<div class="feedback-block ${feedback.verdict}">${escapeHtml(feedback.message)}</div>` : ""}
        ${buttonHtml}
      </div>
      ${
        isChoiceMode || validated
          ? ""
          : `
            <div class="word-help">
              <button type="button" class="chip-button" id="hint-button" ${canShowLetter(item) ? "" : "disabled"}>Show a letter</button>
              <button type="button" class="chip-button" id="give-up-button">Show answer</button>
            </div>
          `
      }
      <p class="keyboard-hint">
        ${isChoiceMode ? `<kbd>1</kbd>–<kbd>${item.choices.length}</kbd> to answer, ` : ""}<kbd>Enter</kbd> ${isChoiceMode ? "for the next word" : "to check and continue"}
      </p>
    </div>
  `;

  bindExerciseEvents(item, validated);
  if (answerMode === "word") {
    // Focus stays in the field after checking, so a phone keyboard stays open
    // and its Enter key moves on to the next word.
    screens.exercise.querySelector("#word-input").focus({ preventScroll: true });
  } else if (validated) {
    screens.exercise.querySelector("#next-button").focus({ preventScroll: true });
  } else if (answerMode === "typing") {
    focusFirstEditableSlot();
  }
}

function renderChoiceMarkup(item, validated) {
  return `
    <div class="choice-list">
      ${item.choices
        .map((choice, index) => {
          const isCorrect = validated && choice === item.answer;
          const isWrong = validated && !isCorrect && choice === state.session.selectedChoice;
          const mark = isCorrect ? "✓" : isWrong ? "✗" : "";
          return `
            <button
              type="button"
              class="choice-button ${isCorrect ? "is-correct" : ""} ${isWrong ? "is-incorrect" : ""}"
              data-choice-index="${index}"
              ${validated ? "disabled" : ""}
            >
              <span class="choice-number" aria-hidden="true">${index + 1}</span>
              <span class="choice-text">${escapeHtml(choice)}</span>
              ${mark ? `<span class="choice-mark">${mark}</span>` : ""}
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderTypingMarkup(item, validated) {
  let index = 0;
  const words = item.answer.split(" ").map((word) => {
    const slots = word
      .split("")
      .map((character) => {
        const slotIndex = index;
        index += 1;
        const isRevealed = item.revealedPositions.includes(slotIndex);
        const value = isRevealed ? character : state.session.typingValue[slotIndex] ?? "";
        return `
          <input
            class="letter-slot ${isRevealed ? "is-revealed" : ""}"
            data-slot-index="${slotIndex}"
            aria-label="Letter ${slotIndex + 1}"
            type="text"
            inputmode="text"
            enterkeyhint="done"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            value="${escapeHtml(value)}"
            ${isRevealed || validated ? "disabled" : ""}
          />
        `;
      })
      .join("");
    // Skip the space between words.
    index += 1;
    return `<div class="letter-word">${slots}</div>`;
  });

  return `<div class="letter-words">${words.join("")}</div>`;
}

function renderWordMarkup(item, validated) {
  const hintTarget = getHintTarget(item.answer);
  const shown = item.revealedPositions.length;
  const letters = state.session.config.specialLetters ?? [];

  return `
    <div class="word-entry">
      <input
        id="word-input"
        type="text"
        aria-label="Your translation"
        placeholder="Your translation"
        enterkeyhint="${validated ? "next" : "done"}"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        value="${escapeHtml(state.session.typedText ?? "")}"
      />
      ${shown && !validated ? `<p class="word-hint">Starts with: <strong>${escapeHtml(hintTarget.slice(0, shown))}${shown < hintTarget.length ? "…" : ""}</strong></p>` : ""}
      ${
        letters.length && !validated
          ? `<div class="special-letters">${letters
              .map((letter) => `<button type="button" class="chip-button" data-letter="${letter}">${letter}</button>`)
              .join("")}</div>`
          : ""
      }
    </div>
  `;
}

function canShowLetter(item) {
  return state.session.config.answerMode === "word"
    ? item.revealedPositions.length < getHintTarget(item.answer).length
    : findNextEditableSlot(0) !== null;
}

function bindWordEvents(item) {
  const input = screens.exercise.querySelector("#word-input");
  const setText = (text) => {
    state.session.typedText = text;
    updateValidateButtonState();
  };
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener("input", () => setText(input.value));

  screens.exercise.querySelectorAll("[data-letter]").forEach((button) => {
    button.addEventListener("click", () => {
      input.setRangeText(button.dataset.letter, input.selectionStart, input.selectionEnd, "end");
      setText(input.value);
      input.focus();
    });
  });

  screens.exercise.querySelector("#hint-button").addEventListener("click", () => {
    const hintTarget = getHintTarget(item.answer);
    let index = item.revealedPositions.length;
    do {
      item.revealedPositions.push(index);
      index += 1;
      // A space alone is no hint, so show the letter after it as well.
    } while (index < hintTarget.length && hintTarget[index - 1] === " ");
    state.session.revealCount += 1;
    renderExerciseScreen();
  });
}

function bindExerciseEvents(item, validated) {
  const { answerMode } = state.session.config;
  screens.exercise.querySelector("#end-button").addEventListener("click", endSession);

  if (validated) {
    screens.exercise.querySelector("#next-button").addEventListener("click", () => {
      goToNextItem();
    });
    if (answerMode === "word") {
      const input = screens.exercise.querySelector("#word-input");
      input.addEventListener("input", () => {
        input.value = state.session.typedText;
      });
    }
    return;
  }

  if (answerMode === "word") {
    bindWordEvents(item);
  } else if (answerMode === "typing") {
    typingInputs = [];
    screens.exercise.querySelectorAll("[data-slot-index]").forEach((input) => {
      const index = Number(input.dataset.slotIndex);
      typingInputs[index] = input;
      input.addEventListener("input", handleTypingInput);
      input.addEventListener("focus", () => {
        activeSlot = index;
        input.select();
      });
      input.addEventListener("keydown", handleTypingKeyDown);
    });

    screens.exercise.querySelector("#hint-button").addEventListener("click", handleRevealLetter);
  } else {
    const choiceButtons = screens.exercise.querySelectorAll("[data-choice-index]");
    choiceButtons.forEach((button) => {
      button.addEventListener("click", () => {
        if (performance.now() >= ignoreChoiceTapsUntil) {
          answerWithChoice(Number(button.dataset.choiceIndex));
        }
      });
    });
  }

  screens.exercise.querySelector("#validate-button")?.addEventListener("click", () => {
    validateCurrentAnswer();
  });
  screens.exercise.querySelector("#give-up-button")?.addEventListener("click", () => {
    state.session.typedText = "";
    validateCurrentAnswer("");
  });
}

function answerWithChoice(index) {
  const item = getCurrentItem();
  state.session.selectedChoice = item.choices[index];
  validateCurrentAnswer();
  if (item.evaluation.isCorrect) {
    startAutoAdvance(item.otherAnswers.length ? AUTO_ADVANCE_LONG_MS : AUTO_ADVANCE_MS);
  }
}

// Moves on after a pause, or as soon as the screen is tapped.
function startAutoAdvance(delay) {
  const startedAt = performance.now();
  autoAdvanceTimer = setTimeout(goToNextItem, delay);
  screens.exercise.querySelector(".exercise").addEventListener("click", (event) => {
    const isButton = Boolean(event.target.closest("button"));
    if (!isButton && performance.now() - startedAt >= TAP_GUARD_MS) {
      goToNextItem();
    }
  });
}

function handleExerciseShortcut(event) {
  const item = getCurrentItem();
  if (!item) {
    return;
  }
  if (event.repeat) {
    // Stop a held Enter from clicking through the words.
    if (event.key === "Enter") {
      event.preventDefault();
    }
    return;
  }
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
    return;
  }

  if (event.key === "Enter") {
    // Other focused buttons keep their normal Enter behaviour.
    const button = event.target.closest?.("button");
    if (button && button.id !== "next-button") {
      return;
    }
    if (item.evaluation) {
      event.preventDefault();
      goToNextItem();
    } else if (canValidate()) {
      event.preventDefault();
      validateCurrentAnswer();
    }
    return;
  }

  if (state.session.config.answerMode === "multiple-choice" && !item.evaluation && /^[1-9]$/.test(event.key)) {
    const index = Number(event.key) - 1;
    if (index < item.choices.length) {
      event.preventDefault();
      answerWithChoice(index);
    }
  }
}

function handleTypingInput(event) {
  const input = event.target;
  const index = Number(input.dataset.slotIndex);
  // Wait for the letter that follows a dead key, e.g. ¨ then u for ü.
  if (event.isComposing && /^[¨´`^~]$/.test(event.data ?? "")) {
    return;
  }
  // event.data is the newly typed letter, wherever the cursor was in the slot.
  const value = (event.data ?? input.value).slice(-1);
  input.value = value;
  state.session.typingValue[index] = value;

  if (value) {
    focusNextEditableSlot(index + 1);
  }

  updateValidateButtonState();
}

function handleTypingKeyDown(event) {
  const input = event.target;
  const index = Number(input.dataset.slotIndex);

  if (event.key === "Backspace" && !input.value) {
    const previousIndex = findPreviousEditableSlot(index - 1);
    if (previousIndex !== null) {
      event.preventDefault();
      const previousInput = typingInputs[previousIndex];
      previousInput.focus();
      previousInput.value = "";
      state.session.typingValue[previousIndex] = "";
      updateValidateButtonState();
    }
  }

  if (event.key === "ArrowLeft") {
    const previousIndex = findPreviousEditableSlot(index - 1);
    if (previousIndex !== null) {
      event.preventDefault();
      typingInputs[previousIndex].focus();
    }
  }

  if (event.key === "ArrowRight") {
    const nextIndex = findNextEditableSlot(index + 1);
    if (nextIndex !== null) {
      event.preventDefault();
      typingInputs[nextIndex].focus();
    }
  }
}

// Reveals the letter in the selected box, or in the next box still hidden.
function handleRevealLetter() {
  const item = getCurrentItem();
  const index = findNextEditableSlot(activeSlot ?? 0) ?? findNextEditableSlot(0);
  if (index === null) {
    return;
  }

  item.revealedPositions.push(index);
  state.session.typingValue[index] = item.answer[index];
  state.session.revealCount += 1;
  renderExerciseScreen();
  focusNextEditableSlot(index + 1);
}

function findNextEditableSlot(startIndex) {
  const item = getCurrentItem();
  if (!item) {
    return null;
  }

  for (let index = startIndex; index < item.answer.length; index += 1) {
    if (item.answer[index] !== " " && !item.revealedPositions.includes(index)) {
      return index;
    }
  }

  return null;
}

function findPreviousEditableSlot(startIndex) {
  const item = getCurrentItem();
  if (!item) {
    return null;
  }

  for (let index = startIndex; index >= 0; index -= 1) {
    if (item.answer[index] !== " " && !item.revealedPositions.includes(index)) {
      return index;
    }
  }

  return null;
}

function focusNextEditableSlot(startIndex) {
  const nextIndex = findNextEditableSlot(startIndex);
  if (nextIndex !== null) {
    typingInputs[nextIndex]?.focus();
  }
}

function focusFirstEditableSlot() {
  const firstIndex = findNextEditableSlot(0);
  if (firstIndex !== null) {
    typingInputs[firstIndex]?.focus();
  }
}

function getUserTypingAnswer() {
  const item = getCurrentItem();
  if (!item) {
    return "";
  }

  return item.answer
    .split("")
    .map((character, index) => {
      if (character === " ") {
        return " ";
      }
      if (item.revealedPositions.includes(index)) {
        return item.answer[index];
      }
      return state.session.typingValue[index] ?? "";
    })
    .join("");
}

function getUserAnswer() {
  switch (state.session.config.answerMode) {
    case "typing":
      return getUserTypingAnswer();
    case "word":
      return state.session.typedText.trim();
    default:
      return state.session.selectedChoice;
  }
}

function canValidate() {
  switch (state.session.config.answerMode) {
    case "typing":
      return getUserTypingAnswer().length === getCurrentItem().answer.length;
    case "word":
      return getUserAnswer() !== "";
    default:
      return false;
  }
}

function updateValidateButtonState() {
  const button = screens.exercise.querySelector("#validate-button");
  if (button) {
    button.disabled = !canValidate();
  }
  // Saved apart from the session, which can be too large to store on every key.
  const { currentIndex, typedText, typingValue } = state.session;
  writeStored("typed", { currentIndex, typedText, typingValue });
}

function evaluateAnswer(item, userAnswer) {
  const answers = [item.answer, ...item.otherAnswers];
  if (state.session.config.answerMode === "word") {
    return matchWholeWord(userAnswer, answers);
  }
  const userKey = normalizeForComparison(userAnswer);
  const isCorrect = answers.some((answer) => normalizeForComparison(answer) === userKey);
  return { verdict: isCorrect ? "correct" : "incorrect", hint: "" };
}

function validateCurrentAnswer(userAnswer = getUserAnswer()) {
  const item = getCurrentItem();
  if (!item || item.evaluation) {
    return;
  }

  const { verdict, hint, shownAnswer } = evaluateAnswer(item, userAnswer);
  const isCorrect = verdict === "correct";
  const revealed = item.revealedPositions.length;
  const correctAnswer = shownAnswer === item.answer ? "" : ` Correct answer: ${item.answer}.`;
  const alsoCorrect = item.otherAnswers.length ? ` Also correct: ${item.otherAnswers.join(" | ")}` : "";

  item.evaluation = {
    userAnswer,
    isCorrect,
  };

  if (isCorrect) {
    if (revealed) {
      state.session.hintedCount += 1;
    } else {
      state.session.correctCount += 1;
    }
    state.session.feedback = {
      verdict,
      message: `${revealed ? "Correct, with revealed letters." : "Correct."} ${item.prompt} = ${item.answer}.${alsoCorrect}`,
    };
  } else {
    state.session.mistakes.push({
      prompt: item.prompt,
      expected: [item.answer, ...item.otherAnswers].join(" | "),
      actual: userAnswer || "(no answer)",
      almost: verdict === "almost",
    });
    state.session.feedback = {
      verdict,
      message: `${verdict === "almost" ? `Almost. ${hint}` : "Incorrect."}${correctAnswer}${alsoCorrect}`,
    };
  }

  announcer.textContent = state.session.feedback.message;
  renderExerciseScreen();
}

function goToNextItem() {
  if (!state.session) {
    return;
  }

  clearTimeout(autoAdvanceTimer);
  autoAdvanceTimer = null;
  ignoreChoiceTapsUntil = performance.now() + TAP_GUARD_MS;
  announcer.textContent = "";
  state.session.currentIndex += 1;
  if (state.session.currentIndex >= state.session.items.length) {
    renderResultsScreen();
    showScreen("results");
    return;
  }

  initializeTypingState();
  window.scrollTo(0, 0);
  renderExerciseScreen();
}

function renderResultsScreen() {
  writeStored("session", state.session);
  const { items, correctCount, hintedCount, mistakes } = state.session;
  const total = items.length;
  const accuracy = total ? Math.round((correctCount / total) * 100) : 0;
  const almostCount = mistakes.filter((mistake) => mistake.almost).length;
  const wrongCount = mistakes.length - almostCount;
  const retryCount = getItemsToRetry().length;
  const remainingCount = state.session.remaining?.length ?? 0;
  const details = [
    hintedCount ? `${hintedCount} with hints` : "",
    almostCount ? `${almostCount} almost right` : "",
    wrongCount ? `${wrongCount} wrong` : "",
  ].filter(Boolean);

  const secondaryButtons = [
    remainingCount
      ? `<button type="button" class="button button-secondary" id="continue-button">Continue, ${remainingCount} left</button>`
      : "",
    retryCount
      ? `<button type="button" class="button button-secondary" id="same-settings-button">New round</button>`
      : "",
  ].filter(Boolean);

  screens.results.innerHTML = `
    <button type="button" class="end-button" id="back-setup-button">‹ List and settings</button>
    <h1 class="screen-title">${correctCount} of ${total} correct · ${accuracy}%</h1>
    <p class="help-text">${details.length ? details.join(", ") : "No mistakes. Well done!"}</p>

    <div>
    ${
      mistakes.length
        ? `
          <h2 class="section-title">To review</h2>
          <ul class="mistake-list">
            ${mistakes
              .map(
                (mistake) => `
                  <li>
                    <p><strong>${escapeHtml(mistake.prompt)}</strong> → ${escapeHtml(mistake.expected)}</p>
                    <p class="help-text">${mistake.almost ? "Almost" : "You"}: ${escapeHtml(mistake.actual)}</p>
                  </li>
                `
              )
              .join("")}
          </ul>
        `
        : ""
    }
    </div>

    <div class="action-bar is-sticky">
      ${
        retryCount
          ? `<button type="button" class="button button-primary" id="retry-button">Retry ${retryCount} ${retryCount === 1 ? "word" : "words"}</button>`
          : `<button type="button" class="button button-primary" id="same-settings-button">New round</button>`
      }
      ${secondaryButtons.length ? `<div class="button-row">${secondaryButtons.join("")}</div>` : ""}
    </div>
  `;

  const onClick = (id, handler) => screens.results.querySelector(id)?.addEventListener("click", handler);
  onClick("#retry-button", startRetrySession);
  onClick("#continue-button", continueSession);
  onClick("#same-settings-button", startSession);
  onClick("#back-setup-button", returnToSetup);
}

function restoreSavedState() {
  const list = readStored("list");
  if (Array.isArray(list?.entries) && list.entries.length && list.meta) {
    state.dataset = list.entries;
    state.datasetMeta = list.meta;
  }

  Object.assign(state.setup, readStored("setup"));

  const session = readStored("session");
  if (!state.dataset.length || !Array.isArray(session?.items)) {
    renderSetupScreen();
    return;
  }

  try {
    state.session = session;
    const typed = readStored("typed");
    if (typed?.currentIndex === session.currentIndex && !getCurrentItem()?.evaluation) {
      session.typedText = typed.typedText;
      session.typingValue = typed.typingValue;
    }
    const finished = session.currentIndex >= session.items.length;
    showScreen(finished ? "results" : "exercise");
    if (finished) {
      renderResultsScreen();
    } else {
      renderExerciseScreen();
    }
  } catch {
    state.session = null;
    renderSetupScreen();
    showScreen("setup");
  }
}

document.addEventListener("keydown", handleExerciseShortcut);
window.addEventListener("popstate", (event) => {
  if (!event.state?.round && isRoundOpen()) {
    endSession();
  }
});
restoreSavedState();

// Offline support on the published site only, so local edits are never cached.
if (location.protocol === "https:" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
