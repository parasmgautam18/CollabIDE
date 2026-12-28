FROM alpine:edge

RUN apk add --no-cache g++ musl-dev \
    && addgroup -g 10001 -S runner \
    && adduser -u 10001 -S -G runner -H -s /sbin/nologin runner \
    && mkdir -p /sandbox \
    && chown runner:runner /sandbox

ENV HOME=/tmp \
    TMPDIR=/tmp

WORKDIR /sandbox
USER 10001:10001

CMD ["g++", "--version"]
