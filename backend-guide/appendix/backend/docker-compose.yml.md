# backend/docker-compose.yml

Copy this file to `project/backend/docker-compose.yml`. 23 lines. Generated from the real code: do not edit here.

```yaml
# Local Postgres + Redis. Needs Docker Desktop: `docker compose up -d`
services:
  db:
    image: postgres:16
    restart: unless-stopped
    environment:
      POSTGRES_USER: pv
      POSTGRES_PASSWORD: pv
      POSTGRES_DB: pennyvault
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data

  redis:
    image: redis:7
    restart: unless-stopped
    ports:
      - "6379:6379"

volumes:
  pgdata:
```
