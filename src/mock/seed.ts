import * as fs from 'fs';
import * as path from 'path';
import { STORE_DIRNAME, EVENTS_FILENAME } from '../store/eventStore';

/**
 * Writes a demo file plus a matching event log, so the timeline, scrubber, diff cards
 * and a *working* revert can be clicked through before real capture is wired up.
 */
export function seedMockData(workspaceRoot: string): { demoFile: string; eventsFile: string } {
  const demoDir = path.join(workspaceRoot, 'demo');
  const demoFile = path.join(demoDir, 'cart.js');

  const v0 = `export function total(items, coupon) {
  const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0)
  const discount = applyCoupon(coupon, subtotal)
  return subtotal - discount
}
`;
  const v1 = `export function total(items, coupon) {
  const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0)
  const valid = coupon && coupon.expiresAt > Date.now() ? coupon : null
  const discount = valid ? applyCoupon(valid, subtotal) : 0
  return subtotal - discount
}
`;
  const v2 = v1.replace(
    'return subtotal - discount',
    'return Math.max(0, subtotal - discount)'
  );

  fs.mkdirSync(demoDir, { recursive: true });
  fs.writeFileSync(demoFile, v2, 'utf8');

  const t0 = Date.now() - 1000 * 60 * 42;
  const session = 'sess_demo';
  const records = [
    {
      id: 'prm_demo1',
      type: 'prompt',
      sessionId: session,
      transcriptPath: null,
      timestamp: t0,
      prompt: 'Fix it so expired coupons are ignored instead of crashing the cart total.',
    },
    {
      id: 'pre_demo1',
      type: 'pre',
      sessionId: session,
      transcriptPath: null,
      timestamp: t0 + 500,
      tool: 'Edit',
      file: demoFile,
      preFile: v0,
    },
    {
      id: 'evt_demo1',
      type: 'edit',
      sessionId: session,
      transcriptPath: null,
      timestamp: t0 + 1000,
      tool: 'Edit',
      file: demoFile,
      hunks: [
        {
          oldContent: '  const discount = applyCoupon(coupon, subtotal)',
          newContent:
            '  const valid = coupon && coupon.expiresAt > Date.now() ? coupon : null\n' +
            '  const discount = valid ? applyCoupon(valid, subtotal) : 0',
        },
      ],
      postFile: v1,
    },
    {
      id: 'prm_demo2',
      type: 'prompt',
      sessionId: session,
      transcriptPath: null,
      timestamp: t0 + 1000 * 60 * 9,
      prompt: 'A big coupon can make the total negative. Clamp it.',
    },
    {
      id: 'pre_demo2',
      type: 'pre',
      sessionId: session,
      transcriptPath: null,
      timestamp: t0 + 1000 * 60 * 9 + 500,
      tool: 'Edit',
      file: demoFile,
      preFile: v1,
    },
    {
      id: 'evt_demo2',
      type: 'edit',
      sessionId: session,
      transcriptPath: null,
      timestamp: t0 + 1000 * 60 * 9 + 1000,
      tool: 'Edit',
      file: demoFile,
      hunks: [
        {
          oldContent: '  return subtotal - discount',
          newContent: '  return Math.max(0, subtotal - discount)',
        },
      ],
      postFile: v2,
    },
  ];

  const eventsFile = path.join(workspaceRoot, STORE_DIRNAME, EVENTS_FILENAME);
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  fs.appendFileSync(eventsFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  // Mock reasoning, as if pulled from a transcript.
  const reasoningFile = path.join(workspaceRoot, STORE_DIRNAME, 'reasoning.json');
  let cache: Record<string, string> = {};
  try {
    cache = JSON.parse(fs.readFileSync(reasoningFile, 'utf8'));
  } catch {
    /* first seed */
  }
  cache.evt_demo1 =
    'The crash happens because applyCoupon() assumes every coupon is still valid. ' +
    'I filter on expiresAt before the price calculation rather than wrapping the call in ' +
    'try/catch — a catch here would also swallow genuine pricing errors and make this ' +
    'much harder to debug later.';
  cache.evt_demo2 =
    'Clamping at the return is the smallest change that fixes it. The alternative — capping ' +
    'the discount at subtotal inside applyCoupon — would hide the fact that an over-large ' +
    'coupon was applied, which reporting may want to see.';
  fs.writeFileSync(reasoningFile, JSON.stringify(cache, null, 2), 'utf8');

  return { demoFile, eventsFile };
}
