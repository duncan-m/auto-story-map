// Times the Dependencies tab's layered layout on generated maps several times the size of this
// one, to check it holds up before relying on it instead of a layout library (ESM-140).
// Run with `npm run build && node scripts/benchmark-dependency-graph.mjs`.
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { parse } from "yaml";
import { dependencyGraph } from "../dist/dependency-graph.js";

const current = parse(await readFile(new URL("../product/story-map.yaml", import.meta.url), "utf8"));
const links = current.stories.reduce((sum, story) => sum + (story.dependsOn?.length ?? 0), 0);
const linksPerStory = links / current.stories.length;
const storiesPerRelease = Math.round(current.stories.length / current.releases.length);
const statuses = ["shipped", "merged", "in-progress", "planned", "planned", "planned", "blocked", "cut"];

/** A deterministic pseudo-random generator, so each run lays out the same maps. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

/** `size` stories in releases of this map's average size, each depending on earlier stories at `density` links per story. */
function generate(size, density, seed = 1) {
  const next = random(seed);
  const stories = [];
  for (let index = 0; index < size; index++) {
    const count = Math.floor(density) + (next() < density % 1 ? 1 : 0);
    // Mostly recent stories, as real chains run through neighbouring releases, with some long reaches.
    const dependsOn = [...new Set(Array.from({ length: index ? count : 0 }, () => {
      const reach = next() < 0.8 ? Math.ceil(next() * Math.min(index, storiesPerRelease * 3)) : Math.ceil(next() * index);
      return `S-${index - reach}`;
    }))].map(id => ({ id }));
    stories.push({
      id: `S-${index}`,
      title: `Generated story ${index}`,
      status: statuses[Math.floor(next() * statuses.length)],
      release: `r${Math.floor(index / storiesPerRelease)}`,
      dependsOn,
    });
  }
  return { stories, releases: [...new Set(stories.map(story => story.release))] };
}

function time(map) {
  let slowest = 0;
  let largest = { nodes: 0, edges: 0 };
  const start = performance.now();
  for (const release of map.releases) {
    const before = performance.now();
    const graph = dependencyGraph(map.stories, release);
    slowest = Math.max(slowest, performance.now() - before);
    if (graph && graph.nodes.length > largest.nodes) largest = { nodes: graph.nodes.length, edges: graph.edges.length };
  }
  return { total: performance.now() - start, slowest, largest };
}

console.log(`This map: ${current.stories.length} stories, ${links} links (${linksPerStory.toFixed(2)} per story), ${current.releases.length} releases.`);
console.log("| Stories | Links per story | Largest graph (nodes, edges) | Slowest release (ms) | Every release (ms) |");
console.log("| --- | --- | --- | --- | --- |");
for (const [factor, density] of [[1, linksPerStory], [5, linksPerStory], [10, linksPerStory], [5, 1.5], [10, 1.5], [20, 1.5]]) {
  const map = generate(current.stories.length * factor, density);
  time(map); // Warm up.
  const { total, slowest, largest } = time(map);
  console.log(`| ${map.stories.length} | ${density.toFixed(2)} | ${largest.nodes}, ${largest.edges} | ${slowest.toFixed(1)} | ${total.toFixed(0)} |`);
}
