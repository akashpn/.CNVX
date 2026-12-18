import os
import tempfile

# Before any app import: a separate Redis database and folder for the tests.
os.environ["CNVX_REDIS_URL"] = "redis://127.0.0.1:6379/15"
os.environ["CNVX_WORKDIR"] = tempfile.mkdtemp(prefix="cnvx-test-")

import pytest
import redis

try:
    redis.Redis.from_url(os.environ["CNVX_REDIS_URL"]).ping()
    REDIS_UP = True
except redis.ConnectionError:
    REDIS_UP = False


@pytest.fixture
def clean_redis():
    if not REDIS_UP:
        pytest.skip("Redis is not running on localhost:6379")
    client = redis.Redis.from_url(os.environ["CNVX_REDIS_URL"])
    client.flushdb()
    yield client
    client.flushdb()
