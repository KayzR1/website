---
title: No one is flying the drones
date: 2026-12
---

In [Skylane](https://github.com/KayzR1/skylane) there is no air traffic controller. Every drone runs the same loop: sense, believe, think, plan, act. It senses through noisy radar and lossy Remote ID, keeps its own table of what it thinks is nearby, and picks its next move from that.

Drones never read each other’s state. The only way one learns about another is through its own sensors, so it dodges where it thinks you are, not where you are. That makes the failures honest, and a lot more fun to debug.
