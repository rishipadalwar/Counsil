// The main workflow: you hand the office a task (text, maybe an image).
// 1. The PM (manager) splits it into parts and assigns them.
// 2. Each assigned role does its part at its desk, a few at a time.
// 3. A meeting starts by itself: everyone sees all the work, debates and refines it.
// 4. The PM writes the final answer for you.
import { getState, save, newId, modelById } from './store.js';
import { streamChat, canSee, notReady } from './llm.js';
import { ROLE_ORDER } from './defaults.js';

const WORKERS = ROLE_ORDER.filter(k => k !== 'pm');
const PARALLEL = 3; // how many roles work at the same time

function pickJson(text) {
  const t = text.replace(/```(?:json)?/g, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

// Checks before any model is called. Returns an error message, or null.
export function checkTask(body) {
  const s = getState();
  if (!String(body.text || '').trim() && !body.image) return 'Describe the task first.';
  if (body.image && !/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(body.image)) return 'That image could not be read. Try a PNG or JPG.';
  if (!s.roles.pm.modelId) return 'The PM is the manager, so the PM desk needs a model first.';
  const team = WORKERS.filter(k => s.roles[k].modelId);
  if (!team.length) return 'Seat at least one model besides the PM.';
  for (const k of ['pm', ...team]) { const why = notReady(modelById(s.roles[k].modelId)); if (why) return why; }
  return null;
}

export async function runTask(body, stream, latestNotes) {
  const s = getState();
  const text = String(body.text || '').trim() || 'Look at the attached image and help with it.';
  const image = body.image || null;
  const rounds = Math.max(1, Math.min(2, Number(body.rounds) || 1));
  const team = WORKERS.filter(k => s.roles[k].modelId);
  const task = { id: newId(), text, hasImage: !!image, ts: Date.now(), plan: null, work: [], turns: [], final: '', status: 'running' };
  const role = k => s.roles[k], model = k => modelById(s.roles[k].modelId);
  const emit = stream.emit, signal = stream.signal;
  const stop = () => { if (signal.aborted) throw new Error('stopped'); };
  emit({ type: 'task', task: { id: task.id, text, hasImage: task.hasImage, ts: task.ts } });

  const sys = (k, extra) => `${role(k).prompt}\n\nYou work in "Counsil", an office of AI colleagues, each a different AI model. You are the ${role(k).name}. The team: ${['pm', ...team].map(r => role(r).name).join(', ')}. The PM is the manager.${latestNotes()}${extra ? '\n\n' + extra : ''}`;
  const withImage = async (k, txt) => image && await canSee(model(k))
    ? [{ type: 'text', text: txt }, { type: 'image_url', image_url: { url: image } }]
    : txt;

  try {
    /* 0. If there's an image, someone who can see describes it for those who can't. */
    let imageNote = '';
    if (image) {
      let eyes = null;
      for (const k of ['pm', ...team]) if (await canSee(model(k))) { eyes = k; break; }
      if (eyes) {
        emit({ type: 'phase', phase: 'look', key: eyes });
        emit({ type: 'work-start', key: eyes, kind: 'look', model: model(eyes).label, assignment: 'Describe the image for the team' });
        const desc = await streamChat(model(eyes), [
          { role: 'system', content: sys(eyes) },
          { role: 'user', content: await withImage(eyes, `The human attached this image to a task: "${text}". Describe the image in detail for teammates who cannot see it: what it shows, any text in it (copy it exactly), layout, colours, and anything relevant to the task. Facts only, no advice yet.`) },
        ], t => emit({ type: 'delta', key: eyes, text: t }), signal);
        imageNote = `\n\nThe human attached an image. ${role(eyes).name} described it:\n${desc}`;
        task.imageNote = desc;
        emit({ type: 'work-end', key: eyes, kind: 'look', content: desc });
      } else {
        imageNote = '\n\n(The human attached an image, but no model in the office can see images. Say so if it matters, and suggest seating a vision model.)';
        emit({ type: 'note', text: 'No model in the office can see images, so the team works from your text only. Seat a vision model (like Nemotron 3.5 Super VL) to fix this.' });
      }
    }
    stop();

    /* 1. The PM plans and assigns. */
    emit({ type: 'phase', phase: 'plan' });
    emit({ type: 'work-start', key: 'pm', kind: 'plan', model: model('pm').label, assignment: 'Split the task and assign it' });
    const roster = team.map(k => `- "${k}": ${role(k).name}. ${role(k).job}`).join('\n');
    const planText = await streamChat(model('pm'), [
      { role: 'system', content: sys('pm') },
      { role: 'user', content: await withImage('pm', `New task from the human:\n"""\n${text}\n"""${imageNote}\n\nYour team (use these ids):\n${roster}\n\nSplit the task into parts and assign each part to the role best suited to it. Give a role nothing if it has nothing useful to add. Each assignment should be one or two concrete sentences. Reply with ONLY this JSON, nothing else:\n{"goal": "one sentence on what the final answer must achieve", "assignments": [{"role": "<id>", "task": "<what this role must do>"}]}`) },
    ], t => emit({ type: 'delta', key: 'pm', text: t }), signal);
    const parsed = pickJson(planText);
    let assignments = (parsed?.assignments || []).filter(a => team.includes(a.role) && String(a.task || '').trim())
      .filter((a, i, arr) => arr.findIndex(b => b.role === a.role) === i)
      .map(a => ({ role: a.role, task: String(a.task).trim().slice(0, 600) }));
    if (!assignments.length) assignments = team.map(k => ({ role: k, task: `Contribute what a ${role(k).name} would to this task.` }));
    task.plan = { goal: String(parsed?.goal || '').slice(0, 300), assignments };
    emit({ type: 'work-end', key: 'pm', kind: 'plan', content: planText });
    emit({ type: 'plan', plan: task.plan });
    stop();

    /* 2. Everyone works on their part. */
    emit({ type: 'phase', phase: 'work' });
    const planLine = assignments.map(a => `- ${role(a.role).name}: ${a.task}`).join('\n');
    await pool(assignments, PARALLEL, async a => {
      stop();
      const k = a.role;
      emit({ type: 'work-start', key: k, kind: 'work', model: model(k).label, assignment: a.task });
      let content;
      try { content = await streamChat(model(k), [
        { role: 'system', content: sys(k) },
        { role: 'user', content: await withImage(k, `The human's task:\n"""\n${text}\n"""${imageNote}\n\nThe PM's plan${task.plan.goal ? ` (goal: ${task.plan.goal})` : ''}:\n${planLine}\n\nYour assignment: ${a.task}\n\nDo your part now. Be concrete and useful, at most 300 words (code can be longer if it's needed). Others are covering the other parts.`) },
      ], t => emit({ type: 'delta', key: k, text: t }), signal); }
      catch (e) {
        if (signal.aborted) throw e;
        // One busy model shouldn't sink the whole task: carry on without its part.
        emit({ type: 'work-end', key: k, kind: 'work', error: e.message, content: '' });
        return;
      }
      task.work.push({ key: k, name: role(k).name, model: model(k).label, assignment: a.task, content });
      emit({ type: 'work-end', key: k, kind: 'work', content });
    });
    stop();
    if (!task.work.length) throw new Error('Nobody could finish their part (the models were busy or failing). Try again in a minute.');
    assignments = assignments.filter(a => task.work.some(w => w.key === a.role));

    /* 3. The meeting: debate and refine. */
    const attendees = ['pm', ...assignments.map(a => a.role)];
    emit({ type: 'phase', phase: 'meeting', attendees });
    const workText = task.work.map(w => `### ${w.name} (assignment: ${w.assignment})\n${w.content}`).join('\n\n');
    const transcript = () => task.turns.map(t => `${t.name}: ${t.content}`).join('\n\n');
    const speak = async (k, kind, instruction) => {
      stop();
      emit({ type: 'turn', key: k, name: role(k).name, model: model(k).label, kind });
      const content = await streamChat(model(k), [
        { role: 'system', content: sys(k, `You are now in a review meeting about this work. The PM chairs. Speak as the ${role(k).name}.`) },
        { role: 'user', content: `The human's task:\n"""\n${text}\n"""${imageNote}\n\nEveryone's work:\n\n${workText}\n\n---\n\n${task.turns.length ? `Meeting so far:\n\n${transcript()}\n\n---\n\n` : ''}${instruction}` },
      ], t => emit({ type: 'delta', key: k, text: t }), signal);
      task.turns.push({ key: k, name: role(k).name, model: model(k).label, kind, content });
      emit({ type: 'turn-end', key: k, content });
      return content;
    };
    await speak('pm', 'open', 'Open the review in 2 to 4 sentences: where the pieces fit together, where they clash, and what you want debated. Do not write the final answer yet.');
    for (let r = 1; r <= rounds; r++) {
      for (const a of assignments) await speak(a.role, 'speech', r === 1
        ? 'Your turn, at most 120 words. Critique the other parts honestly (gaps, mistakes, conflicts with yours), defend or improve your own, and propose concrete fixes.'
        : `Round ${r}, at most 90 words. Respond to the debate: settle disagreements and say what the final answer must include. If you have nothing new, say so in one line.`);
    }

    /* 4. The PM writes the final answer. */
    emit({ type: 'phase', phase: 'final' });
    task.final = await speak('pm', 'final', `Write the FINAL ANSWER for the human now. It is what they will read, so make it complete and self-contained: merge the best of everyone's work, apply the fixes agreed in the meeting, and drop what was rejected. Use clear Markdown with headings. Include code or steps in full where the task needs them. Do not describe the meeting; deliver the result. End with a short "Notes" section only if there are real caveats.`);
    task.status = 'done';
  } catch (e) {
    task.status = 'stopped';
    if (!signal.aborted && e.message !== 'stopped') { task.error = e.message; emit({ type: 'error', message: e.message }); }
  }

  if (task.plan) {
    s.tasks ||= [];
    s.tasks.push(task); s.tasks = s.tasks.slice(-30);
    // The meeting also shows in the meeting room, and its outcome becomes the team's "latest notes".
    if (task.turns.length) {
      s.meetings.push({ id: newId(), topic: `Task: ${text.slice(0, 120)}`, attendees: ['pm', ...task.work.map(w => w.key)], rounds, turns: task.turns, summary: task.final ? task.final.slice(0, 3000) : '', ts: task.ts, stopped: task.status !== 'done', taskId: task.id });
      s.meetings = s.meetings.slice(-50);
    }
    save();
  }
  emit({ type: 'done', task });
}
