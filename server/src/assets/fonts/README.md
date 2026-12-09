# Report fonts

Used by the finance PDF exports (`src/modules/finance/export/pdf-renderer.ts`).

| File                                                    | Font                         | Licence                                              | Source                                                                      |
| ------------------------------------------------------- | ---------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| NotoSans-Regular.ttf, NotoSans-Bold.ttf                 | Noto Sans (Latin, digits, ₹) | SIL Open Font License 1.1 (OFL-NotoSans.txt)         | github.com/notofonts/notofonts.github.io, fonts/NotoSans/hinted/ttf         |
| NotoSansGujarati-Regular.ttf, NotoSansGujarati-Bold.ttf | Noto Sans Gujarati           | SIL Open Font License 1.1 (OFL-NotoSansGujarati.txt) | github.com/notofonts/notofonts.github.io, fonts/NotoSansGujarati/hinted/ttf |

Downloaded 2026-12-07. The Gujarati font has no Latin letters or digits, so text is split into script runs and
each run is drawn with the matching font. Gujarati shaping (conjuncts, reph, vowel-sign reordering) is done by
fontkit, which pdfkit uses for embedded fonts.
