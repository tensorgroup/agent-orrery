# Visual ideas for showing agents

This note keeps the ideas we considered for showing the agents of a Claude Code session.
The project builds idea 1 (the orrery). The other ideas can become themes later.

## The data to show

| Data | Good visual channels |
| --- | --- |
| Parent / child relation | Nesting, lines, orbit, position |
| Context size (used / max) | Fill level, size, brightness |
| Run time | Length, age marks, distance travelled |
| Model / version | Color, shape, species |
| Effort level | Speed, glow, number of rings, heat |
| Status (thinking, tool call, idle, waiting for you) | Animation, icon |
| Tokens, cost, tool calls | Small counters, particles, marks |

## The ideas

1. **Orrery (a solar system).** The main agent is a star. Each subagent is a planet in orbit
   around it. A sub-subagent is a moon. Body size shows context size. Color shows the model.
   Orbit speed or glow shows effort. A tail grows with run time. A planet falls into the star
   when its subagent returns. Good for a live glance; the hierarchy is easy to read.
2. **Transit map (subway lines).** Time moves from left to right. The main agent is the main
   line. A subagent branches off as a new line and merges back when it returns. Line
   thickness shows context. Line color shows the model. Station dots are tool calls. A dashed
   line shows a wait for the person. The most precise idea, and it shows history.
3. **Test-tube rack (a lab bench).** Each agent is a tube. The liquid level is context fill,
   with a line at the auto-compact point. Liquid color shows the model. Bubble rate shows
   effort or activity. Child tubes sit in a smaller rack below their parent. Frost on old
   tubes shows run time. The clearest reading of context; fits a narrow pane.
4. **Bonsai or garden.** The main agent is a trunk. Subagents are branches that grow while
   they run. Leaf density shows context; a wilting branch is near its limit. Species or
   flower color shows the model. Calm, but less exact for numbers.
5. **Kitchen brigade.** The head chef is the main agent. Line cooks are subagents. Pot fill
   shows context; flame height shows effort; apron color shows the model; a ticket rail shows
   run time and the task.
6. **Ant colony / mycelium.** The nest is the main agent. Workers go out on tunnels
   (subagents) and carry results back. Tunnel depth shows nesting; the load shows context.
   Good for many parallel agents; noisy with deep nesting.
7. **Flame graph / icicle chart.** No metaphor. Nested bars show the hierarchy; width shows
   time; fill shows context. Familiar to developers; easy to draw in a terminal.
8. **Fleet of hot-air balloons.** Height shows context use, with a ceiling line at the limit.
   Tethers connect children to their parent. The envelope pattern shows the model. Height
   competes with the hierarchy layout.

## Design notes for all ideas

- Make the metaphor a theme over one data model, so contributors can add themes.
- Always show exact numbers on hover or in a detail line.
- Use shape or pattern as well as color for the model, for color-blind users.
- Test each idea at its real display size.
- A good pair: a live-glance view (orrery or test tubes) and a history view (transit map).
