"""Exercise a real gateway, authenticated TLS host and disposable TCP service."""

import asyncio
import secrets
import socket
import tempfile
import unittest
from contextlib import AsyncExitStack
from pathlib import Path

from tests.ade_fixture import host_at, tcp_echo
from tests.https_e2e import tls_fixture
from tests.web_client import gateway_client


class Ports(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        key = root / "key"
        key.write_text(secrets.token_urlsafe(32))
        key.chmod(0o600)
        host = await self.enterAsyncContext(
            host_at(root / "host", root / "unused", {}, token=key.read_text())
        )
        url, _ = await self.enterAsyncContext(tls_fixture(root, host))
        self.config = {"ade_hosts": {"remote": {"url": url, "token_file": str(key)}}}
        service = await self.enterAsyncContext(
            await asyncio.start_server(tcp_echo, "127.0.0.1", 0)
        )
        self.target = service.sockets[0].getsockname()[1]
        await self.start_gateway()

    async def start_gateway(self):
        self.gateway = await self.enterAsyncContext(AsyncExitStack())
        self.client, self.headers = await self.gateway.enter_async_context(
            gateway_client(self.root / "web", self.config, ca=self.root / "cert.pem")
        )
        async with self.client.get("/api/ports", headers=self.headers) as res:
            self.assertEqual(res.status, 200)
            self.view = await res.json()

    async def change(self, action, status=200, **fields):
        async with self.client.post(
            "/api/ports",
            json={"revision": self.view["revision"], "action": action, **fields},
            headers=self.headers,
        ) as res:
            self.assertEqual(res.status, status, action)
            if status == 200:
                self.view = await res.json()

    async def test_boundary(self):
        async with self.client.get("/api/ports") as res:
            self.assertEqual(res.status, 401)
        async with self.client.post(
            "/api/ports", headers={**self.headers, "Origin": "https://other.test"}
        ) as res:
            self.assertEqual(res.status, 403)
        self.assertEqual(self.view["forwards"], [])
        choices = {row["address"] for row in self.view["addresses"]}
        self.assertTrue({"127.0.0.1", "::1", "0.0.0.0", "::"} <= choices)
        await self.change(
            "save", 400, host="remote", address="", port=9000, targetPort=self.target
        )

    async def test_tls_half_close_restore_and_stop(self):
        address = "127.0.0.1"
        revision = self.view["revision"]
        with socket.socket() as reservation:
            reservation.bind((address, 0))
            port = reservation.getsockname()[1]
            await self.change(
                "save",
                host="remote",
                address=address,
                port=port,
                targetPort=self.target,
            )
            (row,) = self.view["forwards"]
            self.assertFalse(row["enabled"])
            await self.change("enable", 409, revision=revision, id=row["id"])
        await self.change("enable", id=row["id"])
        self.assertTrue(self.view["forwards"][0]["enabled"])
        async with asyncio.timeout(8):
            reader, writer = await asyncio.open_connection(address, port)
            try:
                data = bytes(range(256)) * 1024
                writer.write(data)
                await writer.drain()
                writer.write_eof()
                self.assertEqual(await reader.read(), data + b"finished")
            finally:
                writer.close()
                await writer.wait_closed()
        await self.gateway.aclose()
        await self.start_gateway()
        self.assertTrue(self.view["forwards"][0]["enabled"])
        async with asyncio.timeout(8):
            reader, writer = await asyncio.open_connection(address, port)
            try:
                writer.write(b"ping")
                self.assertEqual(await reader.readexactly(4), b"ping")
                await self.change("disable", id=row["id"])
                self.assertEqual(await reader.read(), b"")
            finally:
                writer.close()
                await writer.wait_closed()
        await self.change("delete", id=row["id"])
        self.assertEqual(self.view["forwards"], [])

    async def test_same_port_different_addresses(self):
        first, second = "127.0.0.1", "127.0.0.2"
        with socket.socket() as left, socket.socket() as right:
            left.bind((first, 0))
            port = left.getsockname()[1]
            right.bind((second, port))
            for address in (first, second):
                await self.change(
                    "save",
                    host="remote",
                    address=address,
                    port=port,
                    targetPort=self.target,
                )
        for row in self.view["forwards"]:
            await self.change("enable", id=row["id"])
        self.assertEqual(
            [row["status"] for row in self.view["forwards"]], ["listening"] * 2
        )
        async with asyncio.timeout(8), AsyncExitStack() as stack:
            clients = []
            for address in (first, second):
                reader, writer = await asyncio.open_connection(address, port)
                stack.callback(writer.close)
                writer.write(address.encode())
                self.assertEqual(
                    await reader.readexactly(len(address)), address.encode()
                )
                clients.append((reader, writer))
            await self.change("disable", id=self.view["forwards"][0]["id"])
            self.assertEqual(await clients[0][0].read(), b"")
            reader, writer = clients[1]
            writer.write(b"still open")
            self.assertEqual(await reader.readexactly(10), b"still open")
