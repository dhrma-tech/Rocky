# Multilingual eval set

Roadmap I2 and I6. Original, fictional material written for Rocky (Apache-2.0): Hindi class notes,
Marathi housing-society minutes and a Hindi-English code-mixed standup transcript, all in Devanagari
or romanised as people actually type. Questions are asked in the document's language and in English
(cross-lingual). Results are reported per bucket (`byBucket` in the report) so a weak language
doesn't hide inside an average.

Run: `pnpm rocky eval --set multilingual --local-only --fresh`.

This set tests text. Speech (Hindi and Marathi lectures through whisper) needs recorded audio with
consent and is not in the repo; see `docs/EVALS.md`.
