# ppo-craft

## Фаза 1a: инфраструктура

Подробности, контракт и ограничения: [docs/infra.md](docs/infra.md).
Единый контракт действий и наблюдений: `shared/protocol.json`.

```bash
docker compose up -d
(cd body && npm install && npm test)
(cd rl && uv sync && uv run python -m unittest discover -s tests -v)

# ручное управление (без Python)
cd body && BOT_COUNT=1 npm run manual

# Python управляет телом: терминал 1
cd body && BOT_COUNT=1 npm start
# терминал 2 (reset меняет мир в квадрате 17x17 вокруг (0,-60,0))
cd rl && uv run python smoke.py --mode manual --seed 42
uv run python smoke.py --mode random --steps 100
uv run python smoke.py --mode reset --resets 100
```
