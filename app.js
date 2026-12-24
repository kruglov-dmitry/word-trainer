const screens = {
  setup: document.querySelector("#screen-setup"),
  exercise: document.querySelector("#screen-exercise"),
  results: document.querySelector("#screen-results"),
};

const MULTIPLE_CHOICE_COUNT = 5;
const PREVIEW_COUNT = 3;
const MODE_LABELS = {
  "multiple-choice": "Multiple choice",
  word: "Type the whole word",
  typing: "Type letter by letter",
};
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

let typingInputs = [];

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

function showScreen(screenName) {
  Object.entries(screens).forEach(([name, element]) => {
    element.classList.toggle("hidden", name !== screenName);
  });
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
  const requestedCount = Number(state.setup.wordCount);
  const count = Math.min(requestedCount, state.dataset.length);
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
  };

  initializeTypingState();
  // Show first: a hidden input cannot take focus.
  showScreen("exercise");
  renderExerciseScreen();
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
}

function updateSetupFromForm() {
  const form = screens.setup.querySelector("form");
  const formData = new FormData(form);
  state.setup.direction = formData.get("direction");
  state.setup.answerMode = formData.get("answerMode");
  state.setup.wordCount = Math.max(1, Math.floor(Number(formData.get("wordCount"))) || 10);
}

function loadWords(text, sourceLabel, { isCsv = false, pasteText = "" } = {}) {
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
  state.datasetMeta = parsed.meta;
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

function renderDatasetSummary() {
  if (!state.dataset.length) {
    return `
      <div class="status-banner info">
        New here? Try a sample list:
        <div class="sample-row">
          ${SAMPLE_LISTS.map(
            (sample, index) =>
              `<button type="button" class="button button-secondary" data-sample-index="${index}">${escapeHtml(sample.label)}</button>`
          ).join("")}
        </div>
      </div>
    `;
  }

  const { sourceLabel, validLines, invalidLines, duplicateLines, invalidExamples } = state.datasetMeta;
  const counts = [
    `${validLines} word pairs`,
    duplicateLines ? `${duplicateLines} duplicates removed` : "",
    invalidLines ? `${invalidLines} lines skipped` : "",
  ].filter(Boolean);

  return `
    <div class="status-banner success">
      <strong>${escapeHtml(sourceLabel)}</strong><br />
      ${counts.join(", ")}
      <ul class="preview-list">
        ${state.dataset
          .slice(0, PREVIEW_COUNT)
          .map((entry) => `<li>${escapeHtml(entry.first)} → ${escapeHtml(entry.second)}</li>`)
          .join("")}
      </ul>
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
  `;
}

function renderSetupScreen(status = null) {
  writeStored("session", null);
  const hasDataset = state.dataset.length > 0;
  const maxWords = state.dataset.length;
  const requestedValue = hasDataset ? Math.min(state.setup.wordCount, maxWords) : state.setup.wordCount;

  screens.setup.innerHTML = `
    <h1 class="screen-title">Word Trainer</h1>
    <p class="screen-copy">Practise your own word list. Your words stay in this browser.</p>
    ${status ? `<div class="status-banner ${status.type}" role="alert">${escapeHtml(status.message)}</div>` : ""}
    ${renderDatasetSummary()}

    <form id="setup-form">
      <div class="setup-grid">
        <div class="field-card">
          <label for="upload-file">${hasDataset ? "Use another file" : "Upload a file"}</label>
          <input id="upload-file" type="file" accept=".txt,.tsv,.csv,text/plain,text/csv" />
          <p class="field-help">One pair per line: <code>word [tab] translation</code>, <code>word - translation</code> or <code>word = translation</code></p>
          <details ${state.pasteText ? "open" : ""}>
            <summary>Or paste words</summary>
            <textarea id="paste-text" rows="6" aria-label="Words to paste" placeholder="der Apfel = the apple">${escapeHtml(state.pasteText)}</textarea>
            <button type="button" class="button button-secondary" id="paste-button">Use these words</button>
          </details>
        </div>

        <div class="field-card">
          <label for="direction">Translation direction</label>
          <select id="direction" name="direction">
            <option value="direct" ${state.setup.direction === "direct" ? "selected" : ""}>Direct: column 1 -> column 2</option>
            <option value="backward" ${state.setup.direction === "backward" ? "selected" : ""}>Backward: column 2 -> column 1</option>
          </select>
        </div>

        <div class="field-card">
          <label for="answer-mode">Answer mode</label>
          <select id="answer-mode" name="answerMode">
            ${Object.entries(MODE_LABELS)
              .map(
                ([mode, label]) =>
                  `<option value="${mode}" ${state.setup.answerMode === mode ? "selected" : ""}>${label}</option>`
              )
              .join("")}
          </select>
        </div>

        <div class="field-card">
          <label for="word-count">Number of random pairs</label>
          <input
            id="word-count"
            name="wordCount"
            type="number"
            min="1"
            ${hasDataset ? `max="${maxWords}"` : ""}
            value="${requestedValue}"
          />
          ${hasDataset ? `<p class="field-help">Maximum: ${maxWords}</p>` : ""}
        </div>
      </div>

      <div class="actions-row">
        <button type="submit" class="button button-primary" ${hasDataset ? "" : "disabled"}>Start exercise</button>
      </div>
    </form>
  `;

  const form = screens.setup.querySelector("#setup-form");
  const uploadInput = screens.setup.querySelector("#upload-file");
  const pasteInput = screens.setup.querySelector("#paste-text");

  // Store choices as they are made, so loading a list does not reset them.
  form.addEventListener("change", () => {
    updateSetupFromForm();
    writeStored("setup", state.setup);
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    updateSetupFromForm();
    writeStored("setup", state.setup);
    startSession();
  });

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

  screens.setup.querySelector("#paste-button").addEventListener("click", () => {
    loadWords(pasteInput.value, "Pasted words", { pasteText: pasteInput.value });
  });

  screens.setup.querySelectorAll("[data-sample-index]").forEach((button) => {
    button.addEventListener("click", () => {
      const sample = SAMPLE_LISTS[Number(button.dataset.sampleIndex)];
      loadWords(sample.text, `Sample: ${sample.label}`);
    });
  });

  screens.setup.querySelector("#remove-list-button")?.addEventListener("click", () => {
    state.dataset = [];
    writeStored("list", null);
    renderSetupScreen();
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
  const { answerMode } = state.session.config;
  const isTypingMode = answerMode === "typing";
  const isChoiceMode = answerMode === "multiple-choice";
  const validated = Boolean(item.evaluation);

  screens.exercise.innerHTML = `
    <h2 class="screen-title">Exercise</h2>
    <p class="screen-copy">${state.session.currentIndex + 1} / ${state.session.items.length}</p>

    <div class="exercise-stack">
      <div class="exercise-card">
        <div class="prompt-card">
          <p class="prompt-label">Translate</p>
          <h3 class="prompt-word">${escapeHtml(item.prompt)}</h3>
        </div>

        ${
          isTypingMode
            ? renderTypingMarkup(item)
            : !isChoiceMode
              ? renderWordMarkup(item, validated)
              : `
              <div class="choice-list">
                ${item.choices
                  .map((choice, index) => {
                    const isSelected = state.session.selectedChoice === choice;
                    const showCorrect = validated && choice === item.answer;
                    const showIncorrect = validated && isSelected && choice !== item.answer;
                    const classNames = [
                      "choice-button",
                      isSelected ? "is-selected" : "",
                      showCorrect ? "is-correct" : "",
                      showIncorrect ? "is-incorrect" : "",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    return `
                      <button
                        type="button"
                        class="${classNames}"
                        data-choice-index="${index}"
                        ${validated ? "disabled" : ""}
                      >
                        <span class="choice-number" aria-hidden="true">${index + 1}</span>
                        <span>${escapeHtml(choice)}</span>
                      </button>
                    `;
                  })
                  .join("")}
              </div>
            `
        }

        <div class="answer-actions">
          ${
            validated
              ? `<button type="button" class="button button-primary" id="next-button">${state.session.currentIndex + 1 === state.session.items.length ? "See results" : "Next word"}</button>`
              : isChoiceMode
                ? ""
                : `<button type="button" class="button button-primary" id="validate-button" ${canValidate() ? "" : "disabled"}>Validate</button>`
          }
          <button type="button" class="button button-ghost" id="restart-button">Back to setup</button>
        </div>

        ${
          state.session.feedback
            ? `
              <div class="feedback-block ${state.session.feedback.verdict}">
                ${escapeHtml(state.session.feedback.message)}
              </div>
            `
            : ""
        }
        <p class="keyboard-hint">
          Keyboard: ${isChoiceMode ? `<kbd>1</kbd>–<kbd>${item.choices.length}</kbd> to answer, ` : ""}<kbd>Enter</kbd> ${isChoiceMode ? "for the next word" : "to validate and continue"}
        </p>
      </div>
    </div>
  `;

  bindExerciseEvents(item, validated);
  if (validated) {
    screens.exercise.querySelector("#next-button").focus();
  } else if (isTypingMode) {
    focusFirstEditableSlot();
  } else if (!isChoiceMode) {
    screens.exercise.querySelector("#word-input").focus();
  }
}

function renderTypingMarkup(item) {
  const answerChars = item.answer.split("");
  const slots = answerChars
    .map((character, index) => {
      const isSpace = character === " ";
      const isRevealed = item.revealedPositions.includes(index);
      const currentValue = isSpace
        ? " "
        : isRevealed
          ? character
          : state.session.typingValue[index] ?? "";

      return `
        <div class="slot-wrap">
          <input
            class="letter-slot ${isSpace ? "is-static" : ""} ${isRevealed ? "is-revealed" : ""}"
            data-slot-index="${index}"
            type="text"
            inputmode="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            value="${escapeHtml(currentValue)}"
            ${isSpace || isRevealed ? "disabled" : ""}
          />
          <button
            type="button"
            class="reveal-button ${isSpace || isRevealed ? "is-used" : ""}"
            data-reveal-index="${index}"
            ${isSpace || isRevealed ? "disabled" : ""}
          >
            ${isSpace ? "Space" : isRevealed ? "Shown" : "Reveal"}
          </button>
        </div>
      `;
    })
    .join("");

  return `
    <div class="letter-grid">
      <div class="slots-row reveal-grid">${slots}</div>
    </div>
  `;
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
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        value="${escapeHtml(state.session.typedText)}"
        ${validated ? "disabled" : ""}
      />
      ${shown ? `<p class="word-hint">Starts with: <strong>${escapeHtml(hintTarget.slice(0, shown))}${shown < hintTarget.length ? "…" : ""}</strong></p>` : ""}
      ${
        validated
          ? ""
          : `
            ${
              letters.length
                ? `<div class="special-letters">${letters
                    .map((letter) => `<button type="button" class="reveal-button" data-letter="${letter}">${letter}</button>`)
                    .join("")}</div>`
                : ""
            }
            <div class="word-help">
              <button type="button" class="reveal-button" id="hint-button" ${shown >= hintTarget.length ? "disabled" : ""}>Show a letter</button>
              <button type="button" class="reveal-button" id="give-up-button">Show answer</button>
            </div>
          `
      }
    </div>
  `;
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

  screens.exercise.querySelector("#give-up-button").addEventListener("click", () => {
    setText("");
    validateCurrentAnswer();
  });
}

function bindExerciseEvents(item, validated) {
  const { answerMode } = state.session.config;
  const restartButton = screens.exercise.querySelector("#restart-button");
  restartButton.addEventListener("click", () => {
    state.session = null;
    renderSetupScreen();
    showScreen("setup");
  });

  if (validated) {
    screens.exercise.querySelector("#next-button").addEventListener("click", () => {
      goToNextItem();
    });
    return;
  }

  if (answerMode === "word") {
    bindWordEvents(item);
  } else if (answerMode === "typing") {
    const inputs = [...screens.exercise.querySelectorAll("[data-slot-index]")];
    typingInputs = inputs;
    inputs.forEach((input) => {
      input.addEventListener("input", handleTypingInput);
      input.addEventListener("focus", () => input.select());
      input.addEventListener("keydown", handleTypingKeyDown);
    });

    const revealButtons = screens.exercise.querySelectorAll("[data-reveal-index]");
    revealButtons.forEach((button) => {
      button.addEventListener("click", handleRevealLetter);
    });
  } else {
    const choiceButtons = screens.exercise.querySelectorAll("[data-choice-index]");
    choiceButtons.forEach((button) => {
      button.addEventListener("click", () => {
        answerWithChoice(Number(button.dataset.choiceIndex));
      });
    });
  }

  screens.exercise.querySelector("#validate-button")?.addEventListener("click", () => {
    validateCurrentAnswer();
  });
}

function answerWithChoice(index) {
  state.session.selectedChoice = getCurrentItem().choices[index];
  validateCurrentAnswer();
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

function handleRevealLetter(event) {
  const button = event.target;
  const index = Number(button.dataset.revealIndex);
  const item = getCurrentItem();
  if (!item || item.revealedPositions.includes(index)) {
    return;
  }

  item.revealedPositions.push(index);
  state.session.typingValue[index] = item.answer[index];
  state.session.revealCount += 1;
  renderExerciseScreen();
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

function validateCurrentAnswer() {
  const item = getCurrentItem();
  if (!item || item.evaluation) {
    return;
  }

  const userAnswer = getUserAnswer();
  const { verdict, hint } = evaluateAnswer(item, userAnswer);
  const isCorrect = verdict === "correct";
  const revealed = item.revealedPositions.length;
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
      message: `${verdict === "almost" ? `Almost. ${hint}` : "Incorrect."} Correct answer: ${item.answer}.${alsoCorrect}`,
    };
  }

  renderExerciseScreen();
}

function goToNextItem() {
  if (!state.session) {
    return;
  }

  state.session.currentIndex += 1;
  if (state.session.currentIndex >= state.session.items.length) {
    renderResultsScreen();
    showScreen("results");
    return;
  }

  initializeTypingState();
  renderExerciseScreen();
}

function renderResultsScreen() {
  writeStored("session", state.session);
  const total = state.session?.items.length ?? 0;
  const correct = state.session?.correctCount ?? 0;
  const mistakes = state.session?.mistakes ?? [];
  const almostCount = mistakes.filter((mistake) => mistake.almost).length;
  const retryCount = getItemsToRetry().length;
  const accuracy = total ? Math.round((correct / total) * 100) : 0;

  screens.results.innerHTML = `
    <h2 class="screen-title">Session summary</h2>
    <p class="summary-copy">
      ${escapeHtml(state.datasetMeta.sourceLabel)},
      ${state.session.config.direction === "direct" ? "direct" : "backward"} translation.
      ${MODE_LABELS[state.session.config.answerMode]}.
    </p>

    <div class="summary-card">
      <div class="stats-grid">
        <div class="stat-box">
          <p class="stat-label">Total words</p>
          <p class="stat-value">${total}</p>
        </div>
        <div class="stat-box">
          <p class="stat-label">Correct</p>
          <p class="stat-value">${correct}</p>
        </div>
        <div class="stat-box">
          <p class="stat-label">Correct with hints</p>
          <p class="stat-value">${state.session.hintedCount}</p>
        </div>
        <div class="stat-box">
          <p class="stat-label">Mistakes</p>
          <p class="stat-value">${mistakes.length - almostCount}</p>
        </div>
        ${
          almostCount
            ? `
              <div class="stat-box">
                <p class="stat-label">Almost right</p>
                <p class="stat-value">${almostCount}</p>
              </div>
            `
            : ""
        }
        <div class="stat-box">
          <p class="stat-label">Accuracy</p>
          <p class="stat-value">${accuracy}%</p>
        </div>
        <div class="stat-box">
          <p class="stat-label">Letters revealed</p>
          <p class="stat-value">${state.session.revealCount}</p>
        </div>
      </div>
    </div>

    <div class="mistake-list">
      ${
        mistakes.length
          ? mistakes
              .map(
                (mistake, index) => `
                  <article class="mistake-card">
                    <h3>${index + 1}. ${mistake.almost ? "Almost right" : "Mistake"}</h3>
                    <p><strong>Prompt:</strong> ${escapeHtml(mistake.prompt)}</p>
                    <p><strong>Your answer:</strong> ${escapeHtml(mistake.actual)}</p>
                    <p><strong>Correct answer:</strong> ${escapeHtml(mistake.expected)}</p>
                  </article>
                `
              )
              .join("")
          : `
            <article class="mistake-card">
              <h3>No mistakes this round</h3>
              <p>You answered every prompt correctly${state.session.hintedCount ? ", some with revealed letters" : ""}.</p>
            </article>
          `
      }
    </div>

    <p class="mistake-note">
      ${retryCount ? "Retry the words you missed, or start" : "Start"} a new random round from the same list.
    </p>

    <div class="result-actions">
      ${retryCount ? `<button type="button" class="button button-primary" id="retry-button">Retry ${retryCount} missed or hinted ${retryCount === 1 ? "word" : "words"}</button>` : ""}
      <button type="button" class="button ${retryCount ? "button-secondary" : "button-primary"}" id="same-settings-button">New random round</button>
      <button type="button" class="button button-secondary" id="back-setup-button">Back to setup</button>
    </div>
  `;

  screens.results.querySelector("#retry-button")?.addEventListener("click", () => {
    startRetrySession();
  });

  screens.results.querySelector("#same-settings-button").addEventListener("click", () => {
    startSession();
  });

  screens.results.querySelector("#back-setup-button").addEventListener("click", () => {
    state.session = null;
    renderSetupScreen();
    showScreen("setup");
  });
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
restoreSavedState();
