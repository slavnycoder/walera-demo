.PHONY: up down reset logs psql test test-backend test-frontend test-e2e record

up:            ## start everything; http://localhost:8081
	docker compose up -d --build --wait
	@echo "Open http://localhost:$${PORT:-8081} in two windows. The admin is at /admin."

down:
	docker compose down

reset:         ## stop and forget the data
	docker compose --profile test down -v

logs:
	docker compose logs -f --tail=50

psql:
	docker compose exec postgres psql -U app -d station

test: test-backend test-frontend test-e2e

test-backend:  ## on a database of its own
	docker compose run --rm --build backend-test

test-frontend:
	cd frontend && npm ci && npm run typecheck && npm test

test-e2e: up   ## in a browser, against the running demo
	cd e2e && npm ci && npx playwright install chromium && npm test

record: up     ## docs/control-room.gif; needs ffmpeg
	mkdir -p docs
	cd e2e && npm ci && npx playwright install chromium && node record.js
