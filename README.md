# Counsil

A 3D AI office that runs on your own computer. Each room is a role (Researcher, Developer, Tester, Designer, Reviewer, PM) staffed by an AI model you pick. Click a room to chat with that role, hand answers from one role to another, or call a meeting where the models discuss a topic together and the PM writes up the decision and action items.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm start
```

Then open http://localhost:4747.

The first time, the Settings panel opens and asks for an **OpenRouter key**. One key reaches Claude, GPT, Gemini, DeepSeek and hundreds more:

1. Sign in at https://openrouter.ai/keys and add a little credit. Models marked "free" work without credit but are rate-limited.
2. Create a key and paste it into Settings in the app.

The key is saved in `.env` in this folder. `.env` is in `.gitignore`, so it is never committed.

### Local models (optional)

Install [Ollama](https://ollama.com) and its models join the lobby automatically. You can also download Ollama models from the lobby's "On this PC" tab. They're free and unlimited, but slow without a good graphics card.

## How to use it

- **Give the team a task:** click "New task", describe what you need and optionally attach or paste an image. The PM (the manager) splits it into parts and assigns them. Each role works on its part at its desk, then they all walk to the meeting room by themselves to debate and refine the work, and the PM hands you one final answer. If some models can't see images, a model that can describes the image for them first.
- **Chat:** click a cabin. Each role has its own instructions (editable under "Role instructions") and its own chat history.
- **Hand off:** under any reply, pick "Hand to…" to send it to another role. Their robot walks over.
- **Meetings:** click "Call a meeting", write a topic, pick who attends and how many rounds. Everyone sees what the others said; the PM closes with a decision, action items and open questions. Every role then sees the latest meeting notes in its chats.
- **Swap models:** open the Lobby to hire models (searchable, with prices), then drag a name onto any cabin, or use "Swap the model at this desk" inside a cabin.

Everything (who sits where, chats, meetings) is saved in `data/state.json`, which is also git-ignored.

## Project layout

```
server/index.js     local web server and API (chat, meetings, lobby, settings)
server/llm.js       OpenRouter and Ollama streaming
server/store.js     saves state to data/state.json and the key to .env
server/task.js      the task workflow: plan, work, meeting, final answer
server/auth.js      password lock for the online version
server/defaults.js  starting roles, prompts and models
public/office.js    the three.js office, robots and animation
public/app.js       side panels and wiring
```

The server only listens on 127.0.0.1, so nothing else on your network can reach it.

## Put it online (Render + Vercel)

The server (with your key) runs on **Render**; the page can also be served from **Vercel**. Online, Counsil is locked with a password so nobody else can spend your OpenRouter credit.

1. **Render:** New → Blueprint → pick this repo. It reads `render.yaml`. Fill in `OPENROUTER_API_KEY`, `APP_PASSWORD` (your password for the office) and, once you have the Vercel address, `ALLOWED_ORIGINS` (e.g. `https://counsil.vercel.app`). Your server ends up at something like `https://counsil.onrender.com`, which also serves the full app by itself.
2. **Vercel:** Add New → Project → import this repo. Add the environment variable `COUNSIL_API_URL` set to your Render address, then deploy.

Good to know about the free plans: the Render server falls asleep after 15 minutes without visitors, so the first visit after a break takes up to a minute to wake it. It also forgets its files when it sleeps, so online Counsil keeps a backup of your office in your browser and restores it automatically.
