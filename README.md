# Word Trainer

Practise vocabulary from your own word list, in the browser. No account or installation.

## Use it

1. Upload a file, paste your words, or pick a sample list.
2. Choose the direction, the answer mode and the number of words.
3. Start the exercise. Mistakes are listed at the end, and you can retry just the
   words you missed or solved with revealed letters.

"End" shows the results so far, and you can continue the round from there.

Keyboard: `1`–`5` picks an answer in multiple choice. `Enter` checks a typed word
and moves on to the next one.

### On a phone

Open the site and choose "Add to Home Screen" (iPhone: Share menu, Android: browser menu).
It then opens like an app and works offline. On iPhone, load your list after adding it,
because the home-screen app does not share saved data with Safari.

### Answer modes

- **Multiple choice:** pick one of up to five answers. After a correct answer the next
  word appears by itself after about a second, or as soon as you tap the screen.
- **Whole word:** any one of several translations separated by `;` or `/` is
  enough, and text in brackets is optional. So are `the`, `a`, `an` and `to` at the start.
  A small typo or a wrong or missing German article counts as "almost right": it does not raise
  accuracy, and the word is offered again for retry.
- **Letter by letter:** one box per letter. "Show a letter" reveals the selected box.

### Checking answers

Answers are compared ignoring upper and lower case. If a prompt appears several
times in the list with different translations, each of them counts as correct;
in letter-by-letter mode, only those that fit the letter boxes shown can be entered.
Words solved with revealed letters are counted separately and do not raise accuracy.

## Word list format

One pair per line, saved as UTF-8 (`.txt`, `.tsv` or `.csv`). These all work:

```
der Apfel<TAB>the apple
der Apfel - the apple
der Apfel = the apple
```

- Dashes and `=` need a space on both sides.
- Comma- or semicolon-separated text works in `.csv` files, or when every line has exactly two values.
- Only the first two columns are used. Exact duplicates are removed.
- Lines that cannot be split into a pair are skipped, and examples are shown.

## Privacy

Word lists are not sent anywhere. The current list, settings and session are kept in
this browser's local storage. "Remove list" deletes the saved list.

## Development

Plain HTML, CSS and JavaScript with no build step. Open `index.html`, or run:

```
python3 -m http.server
```

Every push to `main` publishes the site through `.github/workflows/pages.yml`.
In a new repository or fork, first set Settings → Pages → Source to "GitHub Actions".
New site files must be added to the "Collect site files" step and to `FILES` in `sw.js`.

## Licence

[MIT](LICENSE)
