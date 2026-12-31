# SBRA Bob launch allowance and automatic power matching

## Product policy

The $29 monthly subscription includes one seat. Additional assigned seats cost $10/month, so the launch budget is based on the $10 marginal seat, not on the $29 base subscription.

- 300 independent work credits per paid assigned seat per billing period. The v2 roster defaults to 300 and may explicitly set a smaller equal pilot limit. The production API rejects entitlements above 300.
- One credit covers up to $0.01 of conservatively estimated provider/inspection commitment. The resulting internal monthly commitment ceiling is $3 per seat. At full planned use, $7 remains from a $10 seat before hosting, billing fees, support, taxes and other costs. This is a contribution-margin target, not a profit or invoice guarantee.
- No pooled credits, transfer, rollover, automatic paid overage or member-selected expensive model. The allowance resets only on a verified, non-overlapping subscription renewal.
- The trusted operator must set an independent shared daily commitment cap appropriate to the number of paid seats and configure provider-side spend limits and alerts. Never turn on production compute solely from this estimate.

## Automatic model matching

The production PostgreSQL worker uses the OpenAI Responses API and this standard short-context rate card verified December 30, 2026:

| Tier | Model | Input / 1M tokens | Output / 1M tokens | Typical tasks |
| --- | --- | ---: | ---: | --- |
| Light | GPT-6 Luna (`gpt-6-luna`) | $0.10 | $0.50 | Greetings, bounded rewrite/extraction, simple focused subagent assignments |
| Standard | GPT-6.1 Terra (`gpt-6.1-terra`) | $1.00 | $5.00 | Everyday ambiguous requests, drafts, substantial context, public research |
| Deep | GPT-6.2 Sol (`gpt-6.2-sol`) | $2.00 | $10.00 | Complex analysis/coding, technical or higher-impact work, team planning and synthesis |

Sources: [model catalog](https://developers.openai.com/api/docs/models), [Luna](https://developers.openai.com/api/docs/models/gpt-6-luna), [Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra), [Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [tool pricing](https://developers.openai.com/api/docs/pricing), [Responses request reference](https://developers.openai.com/api/reference/resources/responses/methods/create). Confirm model availability, terms and actual provider rates before staging; the rate card is a versioned launch assumption, not a live-price feed.

No paid classification call is required. A conservative local routing rule examines the stage, current member objective, relevant continuation, assignment, attachment presence and context size. Uncertain requests use Terra rather than Luna. Planning/synthesis and complex or higher-impact assignments use Sol. Hosted search always uses Terra with at most two calls at low search context size. A public browser summary matches power based on the explicit task, never on instructions embedded in a page. No premium Astra auto-upgrade, priority processing, hidden retries or speculative parallel model calls; real specialist jobs still run in parallel and each is separately metered. The standard processing tier is explicitly requested. All outputs include a bounded reasoning/output token limit. Initial routing is deterministic heuristics, not a trained complexity classifier: evaluate representative SBRA tasks and revise against measured quality and cost in staging.

## Metering and UI

- Chat starts at one credit. Team delegation initially reserves six minimum credits (planner, four possible specialists, synthesis); unused reservations release. Public research/inspection starts at five. Actual charge varies with the matched tier and bounded request, and is calculated and committed **before** provider I/O. When necessary extra credits are atomically debited from the same member's remaining allowance; if insufficient, stop the assignment instead of using expensive models silently. The member workspace labels these minimums as "from" and reports credits consumed.
- A route quote uses the complete serialized input's UTF-8 byte length as a conservative token allowance, additional framing, an input/cache buffer, the maximum generated tokens (including hidden reasoning), and tool overhead. Hosted search includes two $0.01 calls and a conservative search-content token estimate. Actual search retrieval size is not strictly controllable, so the provider reports usage afterward. The isolated read-only browser has an internal $0.02 inspection allocation and quotes its maximum permitted snapshot size before network access. Existing global operator-controlled daily spend limits remain enforced.
- Every PostgreSQL monthly usage row retains committed cost even after conversation deletion. Calls must fit both remaining credits and the monthly commitment cap. The shared daily budget and monthly credit/commitment updates are atomic. Actual response token/tool usage is used to conservatively reconcile outliers, including paid incomplete responses. Overrun estimates reduce subsequent economic headroom; they do not invent extra paid customer charges or retroactively exceed the credit allowance. Model cost estimates are deliberately not actual invoices, especially for hosted search, regional premiums, cache, or incomplete/unknown provider responses. Monitor actual provider billing and keep independent provider controls.
- A fresh schema v2 is required. The migration adds a monthly commitment column; it rejects a v1 database that has existing used or reserved credits. If a real pilot has prior usage, perform an audited migration before enabling the new plan; do not zero its balances. Stop all v1 workers before staging v2.
- PostgreSQL is the production candidate. The legacy SQLite development pilot retains its older fixed-credit adapter; do not deploy it to paid SBRA seats.


### Illustrative launch quotes (controlled local calculation, not API calls)

| Representative task | Matched tier | Credits | Available per month if only this task |
| --- | --- | ---: | ---: |
| Short email rewrite | Light | 1 | 300 |
| Prepare for a customer meeting | Standard | 2 | 150 |
| Secure architecture/migration analysis | Deep | 5 | 60 |
| Public CRM pricing research | Standard + search | 20 | 15 |
| Read-only webpage summary | Light + inspection | 5 | 60 |

The figures use short synthetic contexts and recommended launch floors. A real conversation's memory, previous turns, attachments, requested reasoning and tool costs alter the quote, and team assignments meter each stage separately. These figures demonstrate the routing policy, not guaranteed message counts or provider response quality.
## Release checks

On the trusted database/operator host, use the v2 migration and then set **BOB_DAILY_MAX_MICROS** to an explicitly approved daily ceiling. Run:

```powershell
node backend/postgres/migrate.mjs
node backend/postgres/policy.mjs --launch
```

The launch policy sets the minimum costs to 1/5 chat/research credits, with internal commitment floors of 10,000/50,000 micros respectively. Use --status to inspect the configuration and global ledger; --pause disables compute. The optional manual --apply path accepts explicit floors and daily budget; do not use it to lower safeguards without measured evidence. Supply OPENAI_API_KEY only to the worker. Leave hosted search and the browser inspector disabled until explicitly configured, sandboxed and cost-tested. No live provider/account or billing charges are created by these commands in automated tests.

Test model routing and quote bounds, exact provider payloads, failed-call accounting, paid seat cap and real PostgreSQL multi-worker metering. Run a representative task evaluation with actual staging keys and invoice telemetry before production enrollment. Adjust rate card or credit policy deliberately if costs or quality change; preserve the same allowance for all paid seats.

