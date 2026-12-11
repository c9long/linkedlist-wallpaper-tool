'use strict';
// Development aid: render the UI offscreen and save screenshots of each step.
// FWE_TEST_SHOTS=<dir> [FWE_TEST_STEPS=<steps.json>] electron .
// steps.json: [{ "name": "library", "view": "library", "js": "...optional renderer JS...", "wait": 1500 }]

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(ctx) {
  const out = process.env.FWE_TEST_SHOTS;
  fs.mkdirSync(out, { recursive: true });
  let steps = ['library', 'playlists', 'displays', 'create', 'settings'].map((v) => ({ name: v, view: v }));
  if (process.env.FWE_TEST_STEPS) steps = JSON.parse(fs.readFileSync(process.env.FWE_TEST_STEPS, 'utf8'));
  const ui = ctx.showUi();
  const wc = ui.webContents;
  const logs = [];
  wc.on('console-message', (e) => {
    const { level, message, lineNumber, sourceId } = e;
    logs.push(`[${level}] ${message} (${String(sourceId || '').split('/').pop()}:${lineNumber})`);
  });
  if (wc.isLoading()) await new Promise((r) => wc.once('did-finish-load', r));
  await sleep(1200);
  for (const step of steps) {
    try {
      if (step.view) wc.send('fwe:navigate', step.view);
      if (step.main) await new Function('ctx', 'require', `return (async () => { ${step.main} })()`)(ctx, require);
      if (step.js) await wc.executeJavaScript(`(async () => { ${step.js} })()`, true);
      await sleep(step.wait || 1300);
      if (step.name) {
        const img = await wc.capturePage();
        fs.writeFileSync(path.join(out, step.name + '.png'), img.toPNG());
      }
    } catch (err) {
      logs.push(`[step ${step.name}] ${err.stack || err}`);
    }
  }
  fs.writeFileSync(path.join(out, 'console.log'), logs.join('\n'));
  fs.writeFileSync(path.join(out, 'status.json'), JSON.stringify(ctx.manager.status(), null, 2));
  if (!process.env.FWE_TEST_KEEP) app.quit();
}

module.exports = { run };
