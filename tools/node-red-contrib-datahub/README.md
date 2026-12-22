# node-red-contrib-datahub

Custom Node-RED output node for **Nexus-IoT / DataHub** that replaces manual `Buffer` / `Set` / `Get` / `remove` / `delay 1s` / HTTP Request retry loops with a single reliable node.

## Install

```bash
cd ~/.node-red
npm install /Users/deb/Documents/IoT/Nexus-IoT/tools/node-red-contrib-datahub
# Restart Node-RED
```

## Usage

1. Wire your normalized payload (e.g., from your `Pump condition monitoring` → `Data to IS` Function node) directly into **DataHub Ingest**.
2. Paste your project's unified URL (`/api/ingest/e/<token>/payload`) into **Ingest URL**.
3. Set **Device ID** (e.g., `pump`). Leave **API Key** blank when using a `/e/<token>` URL.
4. Click **Deploy**.
   - Offline/failed payloads buffer to disk automatically (survives restarts).
   - Flushes sequentially in batches with exponential backoff (`1s → 2s → 4s → … → 60s`) so it never floods PostgreSQL.
   - To manually clear the queue, send `msg.topic = "clear-buffer"`.
