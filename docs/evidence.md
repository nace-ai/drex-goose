# Evidence: one real call from inside Goose

14 Dec 2026. `goose run` (Goose CLI 1.63.0, OpenRouter provider) with this server configured as the `drex`
extension in `config.yaml`, against `drex-latest` on `console.nace.ai`. The transcript, as Goose printed it:

```
▸ drex_decide drex
    state: Deploy log: migration 0042 failed halfway on prod, 3 of 7 tables altered, writes are erroring for 12% of requests.
    questions:
        next_action:
            type: choice
            instructions: What should we do next?
            criteria:
                retry: re-run the migration
                rollback: roll back the altered tables
                page: page the on-call DBA
        severity:
            type: score
            instructions: How severe is this?
            criteria: low, medium, high, critical

next_action: choice page (0.520) | severity: score 2.58 (critical)
{"model":"drex-max-v2","answers":{"next_action":{"type":"choice","choice":"page","confidence":0.5199558652974627,"probabilities":{"retry":0.0033293453284936082,"rollback":0.31670007780653125,"page":0.6799705768649752}},"severity":{"type":"score","score":2.5809653671873227,"legend":["low","medium","high","critical"],"probabilities":{"0":0.0019000169801648256,"1":0.01826083166595494,"2":0.3768129185402726,"3":0.6030262328136076},"confidence":0.5809653671873231}},"usage":{"input_tokens":166,"output_tokens":298},"evaluation_time_ms":196.3,"request_id":"req_8008ee338131d4e59e4e3ef2f4fc9057"}Drex returned the following for the one `drex_decide` call:

**What should we do next?** Drex chose **page** (page the on-call DBA).
- Reported confidence: 0.52
- Per-option probabilities: page 0.68, rollback 0.32, retry 0.003

The summary line and the per-option probabilities don't agree. The 0.52 confidence doesn't match the 0.68 probability listed for page, so I'd treat the exact figure with some caution. The ranking is the same either way: page first, rollback second, retry a distant third.

**How severe is this?** Drex scored it **2.58** on the low–critical scale, which falls between high and critical.
- Probability by level: low 0.002, medium 0.018, high 0.377, critical 0.603
- Most likely level: **critical**, with high as the main alternative

Drex's answer is a decision-model estimate, so it doesn't replace your own judgment on an incident like this. The raw response also reports a request ID (`req_8008ee338131d4e59e4e3ef2f4fc9057`) if you need to reference this call later.
```
