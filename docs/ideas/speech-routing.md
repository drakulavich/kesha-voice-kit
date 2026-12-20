# Speech routing between installed models

## Problem Statement

How might we send every recording, with no flags, to the installed model that transcribes it best, and say in the output which model ran and why?

Today a file goes to GigaAM only when the top label of audio language detection is one of GigaAM's twelve languages and its confidence is 0.5 or more; everything else goes to Parakeet (`openspec/changes/archive/2026-12-19-add-gigaam-asr/design.md`, D1). That floor was chosen on FLEURS, which is read speech: 98.3% of Russian clips reach GigaAM there. On 150 real Russian voice notes (median 7.6 s, 2.11.0-beta.1, detection only):

| What today's rule does | Notes | Share |
| --- | --- | --- |
| GigaAM | 130 | 86.7% |
| Label in the group, confidence under 0.5: Parakeet | 8 | 5.3% |
| Label outside the group, confidence under 0.5: Parakeet | 8 | 5.3% |
| Label outside the group, confidence 0.5 or more: Parakeet | 4 | 2.7% |

No note was labelled English, so all 150 are taken to be Russian; that is not verified. A floor of 0.4 would reach 91.3%. A person who installed GigaAM expects it to be used for their Russian ([#1784](https://github.com/drakulavich/kesha-voice-kit/issues/1784)).

## Recommended Direction

Decide by the group, not by one label. The detector already computes a probability for each of its 107 languages and the code keeps the top one (`rust/src/lang_id.rs`). The routing question is "is this one of GigaAM's languages", so the sum over the group answers it: Belarusian 0.44 and Russian 0.30 are 0.74 for the group. This costs no second pass.

What is still unsure after that gets a second signal: transcribe with Parakeet (about 0.35 s a clip on a Mac), detect the language of that text, and run GigaAM when it is in the group. This is the only step that can reach the fourth row of the table, where detection is confidently wrong: the group sum cannot, since at most 0.38 is left for the group there. It reaches that row only if "sure of another language" asks for more than 0.5; 0.70 is the first value to test, above the four notes' 0.62 and 0.66. The text step only promotes a file to GigaAM. It never takes one away: for a language Parakeet does not know, such as Kazakh or Georgian, its text is not to be trusted.

The output names the model and the reason in JSON and `--verbose`. Cohere keeps its own rule, the top label at 0.8, until its five languages are measured: they were left out of the calibration, and its route passes a language hint GigaAM's does not.

## Key Assumptions to Validate

- [ ] The group sum brings back most of the 20 missed notes: print the distribution from `detect-lang` and count again on the same 150.
- [ ] The second pass brings back the rest, at a stated floor for "sure of another language": count on the same notes.
- [ ] Ukrainian and English FLEURS clips sent to GigaAM by mistake stay at 1% or less (0.8% and under 0.13% today). The group sum is the risk here: Ukrainian speech whose votes split between Russian and Belarusian.
- [ ] Kazakh and Georgian speech still reaches GigaAM: a probe of each through the new rule.
- [ ] The 150 notes are Russian: check their languages before counting recall on them.
- [ ] The average time added is under 0.5 s a file: about 13% of files take a second pass.
- [ ] The text is better, not only routed differently: word error rate on a set of spontaneous Russian with references (Common Voice Spontaneous Speech 6.0), since the voice notes have none.

## MVP Scope

In: the group sum in routing; the second pass for files still under the floor; the model and the reason in the output. Accepted when at least 98% of the Russian voice notes of the maintainer's own set reach GigaAM (86.7% of 150 today), with the FLEURS wrong-model share and the added time above.

Out: everything under "Not Doing".

## Not Doing (and Why)

- Running both models and keeping the more confident one: confidences of different models do not compare, and it doubles the cost of every unsure file.
- A prior from the person's own history: Stats is off by default, and the behaviour gets harder to explain.
- Routing parts of one recording to different models: the recordings this serves are short.
- A new language detection model: the present one is not used fully yet.
- Detecting on speech instead of the head of the file ([#1774](https://github.com/drakulavich/kesha-voice-kit/issues/1774)): a separate step, it helps long recordings and not notes that fit the 10 s window.

## Open Questions

- What does text language detection say about the text Parakeet writes for a language it does not know, such as Kazakh?
- How is the rule measured for Cohere, whose five languages the voice notes do not hold? Until then it does not change.
- Is one replay enough to choose: the group sum, the second pass and "GigaAM unless sure" over the same 150 notes and the Ukrainian and English FLEURS sets, with the detector's probabilities cached and Parakeet run only where the three disagree.
