FROM python:3.14-slim AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN WALERA_AUTH_SECRET=not-needed-here python manage.py collectstatic --noinput

FROM base AS test
RUN pip install --no-cache-dir -r requirements-dev.txt
CMD ["pytest"]

FROM base
CMD ["gunicorn", "config.wsgi", "--bind=0.0.0.0:8000", "--workers=2", "--threads=8"]
