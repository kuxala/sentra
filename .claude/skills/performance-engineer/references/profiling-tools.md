# Profiling tools by resource and ecosystem

Use whatever is already installed before installing anything. Check a tool's `--help` for current flags; versions differ.

## Contents
1. First 60 seconds on a host
2. CPU profilers
3. Memory
4. I/O, locks and waiting
5. Databases
6. Network and HTTP
7. Benchmark runners
8. Reading a profile without fooling yourself

## 1. First 60 seconds on a host
Which resource is saturated? (Linux; macOS equivalents in brackets.)

| Question | Command |
|---|---|
| Load vs cores, runaway processes | `uptime`, `top` / `htop` |
| CPU user/system/iowait, run queue, swapping | `vmstat 1` (`vm_stat`, `top -l 1`) |
| Per-process CPU, memory, I/O | `pidstat 1` (`top -o cpu`) |
| Disk latency and utilisation | `iostat -xz 1` (`iostat -w 1`) |
| Memory and swap | `free -h` (`memory_pressure`) |
| Peak memory and CPU of one command | `/usr/bin/time -v cmd` (macOS: `/usr/bin/time -l cmd`) |
| GPU | `nvidia-smi` - see `inference-and-gpu.md` |

High CPU with idle I/O: profile CPU. Low CPU with high latency: the process is waiting - see section 4.

## 2. CPU profilers
| Ecosystem | Built in | Sampling / low overhead |
|---|---|---|
| Python | `python -m cProfile -o out.prof app.py` then `python -c "import pstats; pstats.Stats('out.prof').sort_stats('cumulative').print_stats(25)"` | `py-spy record -o flame.svg -- python app.py`; attach to a live process with `py-spy top --pid PID` or `py-spy dump --pid PID` |
| Node.js | `node --cpu-prof app.js` (writes a `.cpuprofile` for Chrome DevTools) | `node --inspect` + DevTools Performance tab |
| Go | `go test -bench=. -cpuprofile cpu.out` then `go tool pprof -top cpu.out`; services: `net/http/pprof` | same - pprof samples |
| JVM | Java Flight Recorder: `java -XX:StartFlightRecording=duration=60s,filename=rec.jfr ...` | async-profiler |
| Rust / C / C++ | Linux: `perf record -g ./bin` then `perf report` | `cargo flamegraph`, `samply record ./bin` |
| macOS native | `sample PID 10` | Instruments (Time Profiler) |
| Browser | DevTools Performance panel | Lighthouse for page-level metrics |

Deterministic profilers (cProfile) inflate call-heavy code; sampling profilers do not. When shares look odd, cross-check with a sampler or with wall-clock timing around the suspect.

## 3. Memory
| Ecosystem | Tool |
|---|---|
| Python | `tracemalloc` (stdlib: snapshot before and after, compare by line); `memray run app.py` then `memray flamegraph <file>` |
| Node.js | `node --heap-prof app.js`; heap snapshots in DevTools; `process.memoryUsage()` over time |
| Go | `go tool pprof` on the heap profile (`-memprofile` or `/debug/pprof/heap`) |
| JVM | JFR allocation events; heap dump (`jmap -dump`) + a heap analyser |
| Native | `heaptrack`, `valgrind --tool=massif` (slow), sanitizers for leaks |

Decide which problem you have: peak too high (find the largest live structure), growth over time (take two snapshots and diff - a leak), or allocation churn hurting CPU (allocation profile, not heap size).

## 4. I/O, locks and waiting
- Wall time much greater than CPU time means waiting. Find out on what: `strace -c -f cmd` (Linux syscall summary), `py-spy dump` or a thread dump to see where threads are parked, application-level timers around each external call.
- Many small sequential calls (N+1 queries, per-item HTTP requests, per-line file writes) is the most common finding. Count calls before timing them.
- Lock contention: thread dumps showing many threads blocked on one monitor; Go `pprof` mutex and block profiles; JFR lock events.
- Async event loops: one blocking call stalls everything. Look for synchronous I/O or CPU work on the loop thread.

## 5. Databases
- Turn on the slow-query log or use `pg_stat_statements` (PostgreSQL) to rank queries by total time, not single-call time.
- `EXPLAIN (ANALYZE, BUFFERS) <query>` on PostgreSQL; `EXPLAIN ANALYZE` on MySQL 8+. Look for sequential scans on large tables, row estimates far from actuals, sorts spilling to disk, nested loops over many rows.
- Run against production-sized data and statistics; an empty dev table always looks fast.
- Count queries per request before optimising any single query.
- Check connection-pool wait time separately from query time.

## 6. Network and HTTP
- Phase timing of one request: `curl -s -o /dev/null -w 'dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' URL`
- Path and loss: `mtr HOST` or `traceroute HOST`.
- Usual suspects: no connection reuse (new TLS handshake per call), chatty sequential calls that could be batched or parallelised, large uncompressed payloads, cross-region hops, DNS lookups on every request.

## 7. Benchmark runners
- Any command: `scripts/bench.py` in this skill, or `hyperfine --warmup 3 'cmd A' 'cmd B'` when installed.
- Micro-benchmarks: `pytest-benchmark` / `timeit` (Python), `go test -bench`, `criterion` (Rust), JMH (JVM), `benchmark.js` or `tinybench` (JS). Use the framework - hand-rolled loops get dead-code-eliminated or measure warm-up.
- HTTP load: `wrk -t4 -c64 -d30s --latency URL`, `hey -n 2000 -c 50 URL`, `oha`, `k6`. See `latency-load-and-cost.md` for how to design the test.

## 8. Reading a profile without fooling yourself
- Sort by cumulative time to find the expensive call tree, by self time to find the hot function.
- A function called a million times cheaply and a function called once slowly need different fixes: reduce calls vs speed up the body.
- Shares come from the profiled run. Re-profile after every fix; the next bottleneck is usually a different one.
- If the profile is flat (nothing above 10%), per-function tuning is finished. Remaining gains come from doing less work overall or from a structural change - which now needs its own evidence.
