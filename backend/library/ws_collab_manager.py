import asyncio
import logging

from fastapi import WebSocket, WebSocketDisconnect
from pycrdt import Doc

from core.model import canvas_page as canvas_page_model
from core.model import scrum_week as scrum_week_model
from core.model import scrum_retro as scrum_retro_model
from library import scrum_cells
import db_engine as db

logger = logging.getLogger("weave.collab")

MSG_SYNC = 0
MSG_AWARENESS = 1
MSG_SCRUM_SAVE = 4

SYNC_STEP1 = 0
SYNC_STEP2 = 1
SYNC_UPDATE = 2

PERSIST_DEBOUNCE_SECS = 30

EMPTY_UPDATE = b'\x00\x00'  # 구조체도 삭제 기록도 없는 Yjs 업데이트 — 한 번도 쓰이지 않은 문서의 전체 상태


async def accept_scrum_socket(ws: WebSocket) -> bool:
    # accept 전 거절하면 브라우저는 4409를 읽지 못한다. 입장·문서 전송은 검사 뒤에만 한다.
    await ws.accept()
    versions = ws.query_params.getlist("scrumSchemaVersion")
    version = scrum_cells.SCRUM_SCHEMA_VERSION
    if versions == [str(version)] or (not versions and version == 1):
        return True
    await ws.close(code=4409, reason="Incompatible Scrum schema")
    return False


def _read_var_uint(data: bytes, offset: int) -> tuple[int, int]:
    """Read a variable-length unsigned integer (LEB128)."""
    result = 0
    shift = 0
    while offset < len(data):
        byte = data[offset]
        offset += 1
        result |= (byte & 0x7F) << shift
        if (byte & 0x80) == 0:
            break
        shift += 7
    return result, offset


def _write_var_uint(value: int) -> bytes:
    """Write a variable-length unsigned integer (LEB128)."""
    result = bytearray()
    while value > 0x7F:
        result.append((value & 0x7F) | 0x80)
        value >>= 7
    result.append(value & 0x7F)
    return bytes(result)


def _encode_state_vector(doc: Doc) -> bytes:
    """Encode sync step 1 message: [MSG_SYNC, SYNC_STEP1, var_uint(len), sv]"""
    sv = doc.get_state()
    return bytes([MSG_SYNC, SYNC_STEP1]) + _write_var_uint(len(sv)) + sv


def _encode_update(doc: Doc, sv: bytes = None) -> bytes:
    """Encode sync step 2 message: [MSG_SYNC, SYNC_STEP2, var_uint(len), update]"""
    if sv is not None:
        update = doc.get_update(sv)
    else:
        update = doc.get_update()
    return bytes([MSG_SYNC, SYNC_STEP2]) + _write_var_uint(len(update)) + update


class Room:
    __slots__ = ('room_id', 'doc', 'connections', 'awareness_states',
                 'persist_task', 'dirty', 'version', 'save_lock', 'saves_pending', 'save_requests')

    def __init__(self, room_id: int, doc: Doc):
        self.room_id = room_id
        self.doc = doc
        self.connections: list[tuple[int, WebSocket]] = []
        self.awareness_states: dict[int, bytes] = {}
        self.persist_task: asyncio.Task | None = None
        self.dirty = False
        self.version = 0  # 편집마다 1씩 오른다 — 저장 도중 편집이 있었는지 _save가 판별한다
        self.save_lock = asyncio.Lock()  # 같은 방 저장을 한 번에 하나씩 돌린다(스냅샷 순서 = 커밋 순서)
        self.saves_pending = 0  # 락을 기다리거나 저장 중인 _save 수 — 0이 아니면 leave가 방을 지우지 않는다
        self.save_requests: dict[WebSocket, tuple[int, int]] = {}  # 연결별 최신 (요청 번호, 문서 버전)


class CollabManager:
    """Yjs 협업 룸 매니저. store는 async get_yjs_state(room_id, db, for_update=False) /
    save_yjs_state(room_id, state, db)를 제공한다. 매니저마다 rooms가 격리됨."""

    def __init__(self, store, *, scrum=False):
        self.store = store
        self.scrum = scrum
        self.rooms: dict[int, Room] = {}

    async def join(self, room_id: int, user_id: int, ws: WebSocket,
                   db_session) -> Room:
        """방 입장: YDoc 로드, 클라이언트 등록"""
        if room_id not in self.rooms:
            # 행을 잠그고 읽는다: 방이 없을 때의 REST 쓰기(apply_external_mutation)가 아직 커밋 전이면 그 커밋을
            # 기다렸다가 결과를 읽는다 — 커밋 전 상태로 방을 열면 이 방이 저장될 때 그 쓰기를 덮는다. 잠금은 호출부
            # 세션이 커밋할 때(입장 직후) 풀린다.
            yjs_state = await self.store.get_yjs_state(room_id, db_session, for_update=True)
            # 로드를 기다리는 사이 같은 방에 먼저 들어온 연결이 방을 만들었을 수 있다 — 덮어쓰면 그
            # 연결이 dict에서 빠진 방에 남아 상대 편집을 못 받는다(apply_external_mutation과 같은 재확인).
            if room_id not in self.rooms:
                doc = Doc()
                if yjs_state:
                    doc.apply_update(yjs_state)
                self.rooms[room_id] = Room(room_id, doc)

        room = self.rooms[room_id]
        room.connections.append((user_id, ws))

        for client_id, state_bytes in room.awareness_states.items():
            await self._send_raw(ws, state_bytes)

        logger.info("User %d joined room %d (%d connections)",
                     user_id, room_id, len(room.connections))
        return room

    async def leave(self, room_id: int, user_id: int, ws: WebSocket):
        """방 퇴장"""
        room = self.rooms.get(room_id)
        if not room:
            return

        room.connections = [
            (uid, w) for uid, w in room.connections if w != ws
        ]
        if self.scrum:
            room.save_requests.pop(ws, None)

        logger.info("User %d left room %d (%d remaining)",
                     user_id, room_id, len(room.connections))

        if not room.connections:
            # 마지막 퇴장은 타이머를 기다리지 않는다. 저장 중 REST 쓰기가 추가되면 새 스냅샷까지 저장한다.
            # 닫힌 방에 타이머를 남기면 옛 문서가 나중에 같은 번호로 열린 방의 편집을 덮을 수 있다.
            while not room.connections:
                if room.persist_task and not room.persist_task.done():
                    room.persist_task.cancel()
                if not room.dirty:
                    break
                version = room.version
                committed = await self._save(room)
                if room.saves_pending or (committed is None and room.version == version):
                    break

            self._close_if_idle(room, retry=True)

    def _close_if_idle(self, room: Room, *, retry=False):
        # 저장 중 다른 연결이 들어오거나 뒤이은 저장이 대기할 수 있다. 새로 열린 같은 번호의 방도 건드리지 않는다.
        if room.connections or room.saves_pending or self.rooms.get(room.room_id) is not room:
            return
        if self.scrum and room.dirty:
            # 마지막 퇴장 때만 한 번 예약한다. 재시도도 실패하면 재입장·다음 쓰기·종료 때까지 문서를 보존한다.
            if retry:
                self._schedule_persist(room)
            return
        del self.rooms[room.room_id]
        logger.info("Room %d closed", room.room_id)

    async def handle_message(self, room_id: int, sender_ws: WebSocket,
                             data: bytes):
        """수신된 binary 메시지 처리"""
        if len(data) < 1:
            return

        room = self.rooms.get(room_id)
        if not room:
            return

        msg_type = data[0]

        if msg_type == MSG_SYNC:
            await self._handle_sync(room, sender_ws, data)
        elif msg_type == MSG_AWARENESS:
            await self._handle_awareness(room, sender_ws, data)
        elif self.scrum and msg_type == MSG_SCRUM_SAVE:
            await self._handle_save_request(room, sender_ws, data)

    async def _handle_save_request(self, room: Room, ws: WebSocket, data: bytes):
        """요청 [4, 즉시 저장 여부, varUint 요청 번호], 응답 [4, 커밋 성공 여부, 같은 번호]."""
        # JS의 양의 안전한 정수는 최대 8바이트다. 잘린 번호나 뒤에 다른 필드가 붙은 요청은 무시한다.
        if not 3 <= len(data) <= 10 or data[1] not in (0, 1):
            return
        request_id, _ = _read_var_uint(data, 2)
        if not 0 < request_id < 2**53 or data[2:] != _write_var_uint(request_id):
            return
        if not any(peer is ws for _, peer in room.connections):
            return

        if not room.dirty:
            await self._send_raw(ws, bytes([MSG_SCRUM_SAVE, 1]) + data[2:])
            return
        room.save_requests[ws] = (request_id, room.version)
        if data[1]:
            await self._save(room)
        elif room.persist_task is None or room.persist_task.done():
            # 이미 진행 중인 저장이 실패해도 뒤늦게 들어온 일반 요청에는 정기 저장 기회를 남긴다.
            self._schedule_persist(room)

    async def _answer_save_requests(self, room: Room, version: int, saved: bool,
                                    requests_at_start: dict[WebSocket, tuple[int, int]]):
        # 저장 중 추가한 편집은 다음 커밋을 기다린다. 소켓 전송은 DB 잠금을 풀고 나서 한다.
        replies = []
        for ws, (request_id, requested_version) in list(room.save_requests.items()):
            # 같은 문서 버전이어도 저장 시작 뒤에 온 요청은 다음 저장에서 실패 여부를 판단한다.
            if not saved and requests_at_start.get(ws) != (request_id, requested_version):
                continue
            if requested_version <= version:
                del room.save_requests[ws]
                data = bytes([MSG_SCRUM_SAVE, int(saved)]) + _write_var_uint(request_id)
                replies.append(self._send_raw(ws, data))
        if replies:
            await asyncio.gather(*replies)

    async def _handle_sync(self, room: Room, sender_ws: WebSocket,
                           data: bytes):
        """Yjs sync protocol 처리"""
        if len(data) < 2:
            return

        sync_type = data[1]

        if sync_type == SYNC_STEP1:
            try:
                sv_len, offset = _read_var_uint(data, 2)
                client_sv = data[offset:offset + sv_len]
                response = _encode_update(room.doc, client_sv)
                await self._send_raw(sender_ws, response)
                sv_msg = _encode_state_vector(room.doc)
                await self._send_raw(sender_ws, sv_msg)
            except Exception as e:
                logger.warning("Sync step 1 error for room %d: %s",
                               room.room_id, e)
                response = _encode_update(room.doc)
                await self._send_raw(sender_ws, response)

        elif sync_type == SYNC_STEP2 or sync_type == SYNC_UPDATE:
            try:
                update_len, offset = _read_var_uint(data, 2)
                update = data[offset:offset + update_len]
                room.doc.apply_update(update)
                room.dirty = True
                room.version += 1
                self._schedule_persist(room)
            except Exception as e:
                logger.warning("Failed to apply update to room %d: %s",
                               room.room_id, e)
                if self.scrum:
                    # 뒤따르는 step 1에 답하면 클라이언트가 이 편집도 반영된 것으로 판단한다.
                    await sender_ws.close(code=1011, reason="Scrum update failed")
                    raise WebSocketDisconnect(code=1011) from e
                return

            await self._broadcast(room, sender_ws, data)

    async def _handle_awareness(self, room: Room, sender_ws: WebSocket,
                                data: bytes):
        """Awareness update relay + storage.

        보낸 연결에게도 돌려준다(y-websocket 표준 서버와 같은 동작). y-websocket 클라이언트는
        30초간 아무 메시지도 못 받으면 끊고 재연결하는데, 방에 혼자면 받을 것이 15초마다 갱신되는
        자기 awareness뿐이다. room.connections 기준으로 보내므로 방에서 빠진 연결은 계속 조용해
        스스로 재연결해 복구된다.
        """
        try:
            if len(data) > 2:
                _, offset = _read_var_uint(data, 1)
                _, offset2 = _read_var_uint(data, offset)
                if offset2 < len(data):
                    client_id, _ = _read_var_uint(data, offset2)
                    room.awareness_states[client_id] = data
        except Exception:
            pass

        await self._broadcast(room, None, data)

    async def _send_raw(self, ws: WebSocket, data: bytes):
        try:
            await ws.send_bytes(data)
        except Exception:
            pass

    async def _broadcast(self, room: Room, sender_ws: WebSocket,
                         data: bytes):
        """sender_ws를 제외하고 broadcast(None이면 방 전원)"""
        if self.scrum and data[:2] == bytes([MSG_SYNC, SYNC_STEP2]):
            # y-websocket은 step 2를 받으면 최초 동기화 완료로 간주한다. 다른 탭·REST의 변경은 update로 전달한다.
            data = bytes([MSG_SYNC, SYNC_UPDATE]) + data[2:]
        dead = []
        for uid, ws in room.connections:
            if ws == sender_ws:
                continue
            try:
                await ws.send_bytes(data)
            except Exception:
                dead.append((uid, ws))

        for item in dead:
            room.connections = [c for c in room.connections if c != item]
            if self.scrum:
                room.save_requests.pop(item[1], None)

    def _schedule_persist(self, room: Room):
        if room.persist_task and not room.persist_task.done():
            room.persist_task.cancel()

        room.persist_task = asyncio.create_task(
            self._debounced_persist(room)
        )

    async def _debounced_persist(self, room: Room):
        try:
            await asyncio.sleep(PERSIST_DEBOUNCE_SECS)
            if self.scrum:
                # 새 입력이 타이머를 다시 걸어도 이미 시작한 커밋과 그 응답은 취소하지 않는다.
                room.persist_task = None
            await self._save(room)
        except asyncio.CancelledError:
            pass
        except Exception as e:
            logger.error("Failed to persist room %d: %s", room.room_id, e)

    async def _save(self, room: Room) -> int | None:
        """커밋한 문서 버전을 반환한다. 스크럼 UPDATE·커밋 실패는 None으로 알린다.
        스냅샷과 커밋 순서가 같도록 save_lock 안에서 문서를 읽는다. 커밋 도중 추가한 편집은 dirty로 남긴다."""
        room.saves_pending += 1
        try:
            async with room.save_lock:
                if self.scrum:
                    if not room.dirty:
                        return room.version
                    requests_at_start = room.save_requests.copy()
                version = room.version
                try:
                    async with db.transactional_session() as session:
                        saved = await self._persist(room, session)
                except Exception as e:
                    if not self.scrum:
                        raise
                    logger.error("Scrum save failed for room %d: %s", room.room_id, e)
                    saved = False
                if saved:
                    logger.info("Persisted room %d version %d", room.room_id, version)
                    if room.version == version:
                        room.dirty = False
        finally:
            room.saves_pending -= 1
            if self.scrum:
                self._close_if_idle(room)
        if self.scrum and room.save_requests:
            await self._answer_save_requests(room, version, saved, requests_at_start)
        return version if saved else None

    async def _persist(self, room: Room, db_session) -> bool:
        """현재 doc 전체를 저장한다. dirty는 건드리지 않는다(_save가 커밋 뒤에 판단)."""
        try:
            state = room.doc.get_update()
            await self.store.save_yjs_state(room.room_id, state, db_session)
            return True
        except Exception as e:
            if self.scrum:
                raise
            logger.error("Persist failed for room %d: %s", room.room_id, e)
            return False

    async def persist_all(self):
        """서버 종료 시 모든 활성 room 영속화"""
        for room_id, room in list(self.rooms.items()):
            if room.dirty:
                try:
                    await self._save(room)
                except Exception as e:
                    logger.error("Shutdown persist failed for room %d: %s",
                                 room_id, e)

    async def apply_external_mutation(self, room_id: int, mutate, db_session) -> None:
        """REST 등 외부 경로에서 room 문서를 변경한다.

        활성 룸이 있으면 라이브 doc에 적용하고 변경분을 연결된 클라이언트에 브로드캐스트
        (열린 브라우저 즉시 반영, 다음 persist에 영속화). 없으면 DB state를 로드해
        변경 후 저장하되 rooms에는 등록하지 않는다(메모리 누수 방지). mutate(doc)는 동기.
        """
        room = self.rooms.get(room_id)
        if room is None:
            # 활성 룸 없음: DB state 로드 → 변경 → 저장. 로드는 행을 잠근다. 잠금은 요청 세션이 커밋할 때(라우트)
            # 풀리므로, 같은 문서의 다른 REST 쓰기나 방 입장은 이 쓰기가 커밋된 뒤의 상태를 읽는다 — 동시에 온 쓰기
            # 두 개가 같은 옛 상태 위에 써서 나중 커밋이 앞 쓰기를 덮지 않는다. 로드 await 동안 WS 클라이언트가 join해
            # 룸이 생길 수 있으므로, 저장 직전 다시 확인해 그 경우 라이브 경로로 합류시킨다(전체 doc 덮어쓰기로 인한
            # WS 편집 유실 방지).
            state = await self.store.get_yjs_state(room_id, db_session, for_update=True)
            room = self.rooms.get(room_id)
            if room is None:
                doc = Doc()
                if state:
                    doc.apply_update(state)
                mutate(doc)
                await self.store.save_yjs_state(room_id, doc.get_update(), db_session)
                return
        before = room.doc.get_state()
        mutate(room.doc)
        # 문서를 바꾼 직후, 첫 await(전송) 전에 dirty·버전·저장 예약을 처리한다(_handle_sync와 같은 순서). 느린 연결로
        # 전송을 기다리는 사이 마지막 연결이 나가면 leave가 dirty를 보고 이 변경까지 저장한 뒤 방을 닫고, 옛 스냅샷으로
        # 진행 중이던 저장은 버전이 바뀐 것을 보고 dirty를 내리지 않는다. 전송 뒤에는 방을 건드리지 않으므로, 그사이
        # 닫힌 방 객체에 늦은 저장 예약이 생기지 않는다.
        room.dirty = True
        room.version += 1
        self._schedule_persist(room)
        await self._broadcast(room, None, _encode_update(room.doc, before))

    async def snapshot_state(self, room_id: int, db_session) -> bytes | None:
        """현재 yjs_state: 활성 룸이면 인메모리 doc(최신), 아니면 DB."""
        room = self.rooms.get(room_id)
        if room is not None:
            return room.doc.get_update()
        return await self.store.get_yjs_state(room_id, db_session)


class CanvasPageStore:
    """캔버스 페이지 yjs_state store."""
    async def get_yjs_state(self, room_id, db_session, for_update=False):
        # 방 입장은 행을 잠그고 읽는다: 방이 없을 때의 편집기 밖 본문 쓰기(REST·MCP)는 같은 UPDATE에서 yjs_state를
        # 비운다(core/controller/canvas_page.update). 그 쓰기가 커밋되기 전 상태로 방을 열면 편집기가 옛 문서로 열려
        # 그 HTML을 다시 저장해 쓰기를 덮는다. 그 쓰기도 방을 확인하기 전에 이 행을 잠근다.
        return await canvas_page_model.get_yjs_state(room_id, db_session, for_update)

    async def save_yjs_state(self, room_id, state, db_session):
        # 아무것도 들어간 적 없는 문서(빈 업데이트)는 저장하지 않는다. 편집기는 yjs_state가 있으면 content로 문서를 채우지
        # 않으므로, content로 채우기 전에 끝난 편집 세션(다시 읽기 실패·응답 전 닫기)이 빈 상태를 남기면 다음 편집기가
        # 본문 대신 빈 문서로 열린다. 본문을 모두 지운 문서는 삭제 기록이 남아 빈 업데이트가 아니므로 그대로 저장된다.
        if state == EMPTY_UPDATE:
            return
        await canvas_page_model.save_yjs_state(room_id, state, None, db_session)


class ScrumWeekStore:
    """스크럼 주(週) yjs_state store."""
    async def get_yjs_state(self, room_id, db_session, for_update=False):
        return await scrum_week_model.get_yjs_state(room_id, db_session, for_update)

    async def save_yjs_state(self, room_id, state, db_session):
        await scrum_week_model.save_yjs_state(room_id, state, db_session)


class ScrumRetroStore:
    """스크럼 회고 yjs_state store."""
    async def get_yjs_state(self, room_id, db_session, for_update=False):
        return await scrum_retro_model.get_yjs_state(room_id, db_session, for_update)

    async def save_yjs_state(self, room_id, state, db_session):
        await scrum_retro_model.save_yjs_state(room_id, state, db_session)


collab_manager = CollabManager(CanvasPageStore())
scrum_week_collab_manager = CollabManager(ScrumWeekStore(), scrum=True)
scrum_retro_collab_manager = CollabManager(ScrumRetroStore(), scrum=True)
