# Services: latency, load, concurrency and cost

## Measure the right thing
- Report p50, p95 and p99 (and max) at a stated request rate. A mean hides the tail that users feel; p99 with fewer than about 1,000 samples is mostly noise.
- Split one request into segments and time each: queue wait, auth, each downstream call, database, serialisation, network. Tracing spans or a handful of timers is enough. The slow segment is where to dig.
- Separate cold from warm: first request after deploy, cache misses, JIT warm-up, connection setup, model load.
- Server-side latency and client-observed latency differ by network and queueing; say which one a number is.

## Designing a load test
1. **Workload**: realistic mix of endpoints, payload sizes and data distribution. Uniform random keys hide cache and lock behaviour; replay production traffic shapes where possible.
2. **Open vs closed loop**: a closed-loop tool (fixed number of clients, each waiting for a response) slows down when the server slows down and under-reports tail latency. For latency under a target rate, drive a fixed arrival rate (`wrk2 -R`, `k6` constant-arrival-rate, `oha -q`) and check achieved rate equals requested rate.
3. **Ramp**: step the rate up (for example 25, 50, 100, 200 RPS), hold each step long enough to stabilise, and record latency percentiles, error rate and resource utilisation per step. The knee of that curve is the capacity; the first resource to saturate at the knee is the bottleneck.
4. **Environment**: load generator on a separate machine with headroom; same instance type and data volume as production, or state the difference.
5. **Errors count**: a run with errors is not a faster run. Report error rate beside latency.

## Concurrency and queueing
- Latency climbs sharply as utilisation approaches 100%; plan for a steady state around 60-70% of measured capacity for latency-sensitive services.
- Throughput stops scaling with added workers when something shared saturates: a lock, a connection pool, the database, one core (GIL or a single event loop), a downstream rate limit. Find it before adding instances.
- Pool sizing: time waiting for a connection is latency no query plan will fix. More connections than the database can serve makes things worse.
- Fan-out: total latency is the slowest branch, and tail probability compounds - ten parallel calls each with a 1% slow path give about a 10% slow request. Timeouts, hedging or fewer calls help more than a faster median.
- Backpressure: an unbounded queue turns overload into unbounded latency. Prefer bounded queues and load shedding with explicit errors.
- Autoscaling only helps if it triggers on the resource that actually saturates. Scaling on a metric that stays low while latency is bad (GPU utilisation when the CPU is the limit, CPU when the pool is the limit) never fires; scale on queue depth, in-flight requests or latency instead, and account for how long a new instance takes to become useful.

## Caches
A cache is a correctness liability bought for speed. Before adding one, write down: what is cached, the key, how it is invalidated, the staleness users will accept, the expected hit rate (measure with a dry run that only counts hits), and behaviour when it is cold or down. If the uncached path can be made fast enough, prefer that.

## Cost
- Unit cost first: `cost per request = (instance price per hour x instances) / (requests per hour actually served)`. Do the same per job, per 1k tokens, per GB processed. Optimise the unit cost, not the bill.
- Utilisation tells you where the money goes: instances at 10-20% average CPU are a right-sizing problem, not a performance problem.
- Order of cheap wins: remove idle or orphaned resources -> right-size -> fix the bottleneck that forces over-provisioning -> autoscale on the metric that actually saturates -> reserved or spot pricing -> architecture.
- Prices change. Look up the current price on the provider's pricing page, record the date and region, and label any projection an Estimate with the arithmetic shown.
- A speedup is a cost reduction only if capacity is then actually removed or reused.
