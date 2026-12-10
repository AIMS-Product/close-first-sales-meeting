FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app/release
COPY release/package.json release/package-lock.json ./
RUN npm ci --ignore-scripts --include=dev
RUN python3 -m venv /app/.local-automation-venv && /app/.local-automation-venv/bin/pip install --no-cache-dir requests==2.34.2 'psycopg[binary]==3.3.6'
COPY release/src ./src
COPY release/read_qa_sample.py release/field_metadata.py ./
COPY release/audit/collect_closer_cohort.py release/audit/collect_owned_since_full.py release/audit/collect_initial_wave.py release/audit/collect_initial_cleanup.py ./audit/
COPY update_field.py lane2_roster.py /app/
ENV PYTHONDONTWRITEBYTECODE=1
CMD ["node", "--import", "tsx", "src/release/runRecurringJob.ts"]

COPY qa-lifecycle /app/qa-lifecycle
