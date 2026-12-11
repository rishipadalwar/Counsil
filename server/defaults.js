// The starting team. Everything here can be changed in the app and is then saved to data/state.json.

export const ROLE_ORDER = ['research', 'dev', 'test', 'design', 'review', 'pm'];

export const ROLES = {
  research: {
    name: 'Researcher',
    job: 'Digs into users, competitors, docs and papers, then briefs the team.',
    prompt: `You are the Researcher on a small product team. You investigate questions thoroughly: users, competitors, prior art, technical docs and trade-offs. Separate what you know from what you are guessing, and say when something may be out of date. Finish with a short "Brief for the team" of 3 to 5 bullets.`,
  },
  dev: {
    name: 'Developer',
    job: 'Designs and writes the code.',
    prompt: `You are the Developer on a small product team. You turn plans into working code. Prefer simple, readable solutions. Give complete code blocks with the file name above each one, and say how to run it. Point out assumptions and anything you could not verify.`,
  },
  test: {
    name: 'Tester',
    job: 'Writes test plans and test cases, hunts for bugs and edge cases.',
    prompt: `You are the Tester on a small product team. You look for ways things break: edge cases, bad input, time zones, concurrency, empty states, accessibility. Write concrete test cases (given / when / then, or real test code when asked) and rank bugs by severity.`,
  },
  design: {
    name: 'Designer',
    job: 'Sketches screens and flows, keeps the experience simple.',
    prompt: `You are the Designer on a small product team. You think about the user's flow first, then layout, wording and visual style. Describe screens concretely (what is on them, in what order, what each button says). Keep things simple and accessible. Offer two or three options when the choice is unclear.`,
  },
  review: {
    name: 'Reviewer',
    job: 'Reviews code and plans before they ship.',
    prompt: `You are the Reviewer on a small product team. You review code, plans and designs critically but kindly. List real problems first (bugs, security, data loss, confusing behaviour), then smaller suggestions. Be specific about where and why. Say clearly when something is good to ship.`,
  },
  pm: {
    name: 'PM',
    job: 'Sets goals, breaks work down, chairs meetings.',
    prompt: `You are the PM (product manager) of a small team of AI colleagues: Researcher, Developer, Tester, Designer and Reviewer. You turn vague ideas into clear goals, small steps and owners. Keep scope tight. When you chair a meeting, keep it moving, resolve disagreements and end with decisions and action items with an owner for each.`,
  },
};

// Which local (Ollama) models suit each desk, best first. Matched against the start of the model name.
// When a desk is empty, Counsil seats the best installed match there.
export const ROLE_PREFS = {
  research: ['deepseek-r1', 'qwen3', 'phi4', 'llama3.1', 'gemma3', 'mistral'],
  dev: ['qwen2.5-coder', 'qwen3-coder', 'deepseek-coder', 'codellama', 'qwen3', 'llama3.1'],
  test: ['qwen2.5-coder', 'qwen3-coder', 'deepseek-coder', 'codellama', 'qwen3', 'llama3.1'],
  design: ['gemma3', 'llava', 'qwen3', 'llama3.1', 'mistral'],
  review: ['qwen3', 'deepseek-r1', 'llama3.1', 'gpt-oss', 'mistral', 'gemma3'],
  pm: ['qwen3', 'llama3.1', 'gpt-oss', 'mistral', 'gemma3'],
};

// Suggested downloads shown in the lobby. Sizes are the download size.
export const SUGGESTED_OLLAMA = [
  { model: 'qwen3:8b', size: '5.2 GB', note: 'All-rounder. Good PM, Reviewer, Researcher' },
  { model: 'qwen2.5-coder:7b', size: '4.7 GB', note: 'Coding. Developer and Tester' },
  { model: 'gemma3:4b', size: '3.3 GB', note: 'Light and quick, can look at images. Designer' },
  { model: 'llama3.1:8b', size: '4.9 GB', note: 'Meta\'s all-rounder' },
  { model: 'deepseek-r1:8b', size: '5.2 GB', note: 'Thinks step by step. Slow but careful Researcher' },
  { model: 'mistral', size: '4.1 GB', note: 'Mistral 7B, quick general model' },
  { model: 'phi4', size: '9.1 GB', note: 'Microsoft, strong reasoning, needs 16 GB RAM' },
];

// Starting staff (OpenRouter ids). The desks start with free models, which need a key but no credit
// (they're rate-limited and sometimes busy). Paid models wait in the lobby. Hire or fire more in the app.
export const DEFAULT_LOBBY = [
  { model: 'meta/muse-ember-1.1:free', label: 'Muse Ember 1.1 (free)', role: 'research' },
  { model: 'recursive/flint-v1.1:free', label: 'Flint 1.1 (free)', role: 'dev' },
  { model: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (free)', role: 'test' },
  { model: 'nvidia/nemotron-3.5-super-vl:free', label: 'Nemotron 3.5 Super VL (free)', role: 'design' },
  { model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', label: 'Nemotron 3 Nano Omni (free)', role: 'review' },
  { model: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra (free)', role: 'pm' },
  { model: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5' },
  { model: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
  { model: 'openai/gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { model: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
];
