FROM python:3.11-alpine

RUN addgroup -g 10001 -S runner \
    && adduser -u 10001 -S -G runner -H -s /sbin/nologin runner \
    && mkdir -p /sandbox \
    && chown runner:runner /sandbox

ENV HOME=/tmp \
    TMPDIR=/tmp \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /sandbox
USER 10001:10001

CMD ["python3", "--version"]
