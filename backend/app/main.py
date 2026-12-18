from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from arq import create_pool
from arq.connections import RedisSettings
from fastapi import FastAPI

from app import config
from app.api.jobs import api


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.pool = await create_pool(RedisSettings.from_dsn(config.REDIS_URL))
    yield
    await app.state.pool.aclose()


app = FastAPI(title="CNVX", lifespan=lifespan)
app.include_router(api)
