# Counsil

A 3D AI office that runs on your own computer. Each room is a role (Researcher, Developer, Tester, Designer, Reviewer, PM) staffed by an AI model you pick. Click a room to chat with that role, hand answers from one role to another, or call a meeting where the models discuss a topic together and the PM writes up the decision and action items.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer and [Ollama](https://ollama.com), which runs the AI models on your own PC for free.

1. Install Ollama (Linux):

   ```bash
   curl -fsSL https://ollama.com/install.sh | sh
   ```

2. Download a starter team (about 13 GB):

   ```bash
   ollama pull qwen3:8b
   ollama pull qwen2.5-coder:7b
   ollama pull gemma3:4b
   ```

3. Start Counsil:

   ```bash
   npm install
   npm start
   ```

4. Open http://localhost:4747. Your installed models are seated at the desks automatically: coding models go to Developer and Tester, all-rounders to PM, Reviewer and Researcher, and Gemma to Designer. You can also download more models from the lobby.

If you have an NVIDIA graphics card, install its driver (`sudo ubuntu-drivers install` on Ubuntu, then reboot) so Ollama can use it. Replies are many times faster than on the CPU.

### Cloud models (optional)

To add cloud models such as Gemini, GPT or Claude, get a key at https://openrouter.ai/keys and paste it into Settings in the app. Then hire them from the lobby's "Cloud" tab. The key is saved in `.env`, which is git-ignored and never committed.

## How to use it

- **Chat:** click a cabin. Each role has its own instructions (editable under "Role instructions") and its own chat history.
- **Hand off:** under any reply, pick "Hand to…" to send it to another role. Their robot walks over.
- **Meetings:** click "Call a meeting", write a topic, pick who attends and how many rounds. Everyone sees what the others said; the PM closes with a decision, action items and open questions. Every role then sees the latest meeting notes in its chats.
- **Swap models:** open the Lobby to download local models or hire cloud ones, then drag a name onto any cabin, or use "Swap the model at this desk" inside a cabin.

Everything (who sits where, chats, meetings) is saved in `data/state.json`, which is also git-ignored.

## Project layout

```
server/index.js     local web server and API (chat, meetings, lobby, settings)
server/llm.js       OpenRouter and Ollama streaming
server/store.js     saves state to data/state.json and the key to .env
server/defaults.js  starting roles, prompts and models
public/office.js    the three.js office, robots and animation
public/app.js       side panels and wiring
```

The server only listens on 127.0.0.1, so nothing else on your network can reach it.
