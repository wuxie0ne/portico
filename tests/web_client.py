"""Sign in to an isolated Go gateway. Requests opt in to the returned cookie."""

from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from aiohttp import ClientSession, DummyCookieJar

from tests.gateway import login_code, workspace


async def signed_in_client(case, root, config, *, ca=None):
    return await case.enterAsyncContext(gateway_client(root, config, ca=ca))


@asynccontextmanager
async def gateway_client(root, config, *, ca=None):
    async with (
        workspace(root, config, ca=ca) as origin,
        ClientSession(origin, cookie_jar=DummyCookieJar()) as client,
    ):
        headers = {"Host": urlsplit(origin).netloc, "Origin": origin}
        async with client.post(
            "/api/login", data=await login_code(), headers=headers
        ) as response:
            response.raise_for_status()
            (cookie,) = response.cookies.values()
            headers["Cookie"] = f"{cookie.key}={cookie.coded_value}"
        yield client, headers
