import asyncio
import hashlib
import json
import logging
import re
from datetime import datetime, timezone

import jwt
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from config import JWT_SECRET_KEY, JWT_ALGORITHM, COOKIE_NAME, WS_MAX_MESSAGE_BYTES
from library.origins import reject_ws_if_forbidden_origin
from library.ws_manager import manager, schedule_token_expiry_close
from core.controller.chat_upload import ALLOWED_EXTENSIONS, MAX_FILE_SIZE
from core.model import chat_message as message_model
from core.model import chat_member as member_model
from core.model import chat_attachment as attachment_model
from core.model import task as task_model
from core.model import canvas_page as canvas_page_model
from core.model import task_issue as issue_model
from core.model import user as user_model
from library import notification_service
from routers.schema.chat import ChatMessageSend
import db_engine as db

router = APIRouter()
logger = logging.getLogger(__name__)
_push_tasks: set[asyncio.Task] = set()

# 채팅 첨부는 /chat/upload가 생성한 chat 서브디렉터리 파일만 허용한다(SEC-41).
# startswith('/api/uploads/')는 '//host/...'·'/../..' 같은 경로를 통과시켜 약하므로,
# 정확한 chat 업로드 URL 형식만 매칭한다(실 서빙 경계는 uploads 라우트가 한 번 더 검증).
_ATTACHMENT_URL_RE = re.compile(r'^/api/uploads/chat/[A-Za-z0-9._-]+$')


def _parse_message(data: dict) -> ChatMessageSend | None:
    try:
        sent = ChatMessageSend.model_validate(data)
    except ValidationError:
        return None
    if not (sent.content or sent.task_id or sent.canvas_page_id or sent.issue_id or sent.attachments):
        return None
    for file in sent.attachments:
        if not _ATTACHMENT_URL_RE.fullmatch(file.file_url):
            return None
        if sent.client_message_id:
            path = re.fullmatch(r'/api/uploads/chat/chat_(\d+)_[a-f0-9]{12}(\.[a-z0-9]+)', file.file_url)
            if (not path or path[1] != str(sent.room_id) or path[2] not in ALLOWED_EXTENSIONS
                    or not {'file_type', 'file_size'} <= file.model_fields_set or not file.file_type.strip()
                    or file.file_size > MAX_FILE_SIZE or not file.file_name.strip()):
                return None
    return sent


def _request_hash(sent: ChatMessageSend) -> bytes | None:
    if sent.client_message_id is None:
        return None
    # 본문 공백과 멘션 중복·순서는 스키마에서 정리한다. 첨부 순서는 전송 내용의 일부다.
    fields = sent.model_dump(exclude={'client_message_id'})
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).digest()


async def _message_event(msg, username, avatar, attachments, session):
    message = {
        'message_id': msg['message_id'],
        'room_id': msg['room_id'],
        'sender_id': msg['sender_id'],
        'sender_name': username,
        'sender_avatar_url': avatar.get('avatar_url'),
        'sender_avatar_color': avatar.get('avatar_color'),
        'content': msg['content'],
        'created_at': msg['created_at'],
        'task_ref': None,
        'doc_ref': None,
        'issue_ref': None,
        'attachments': attachments,
    }
    if msg['client_message_id']:
        message['client_message_id'] = str(msg['client_message_id'])
    if msg['task_id']:
        task = await task_model.find_by_id(msg['task_id'], session)
        if task:
            message['task_ref'] = {
                'task_id': task['task_id'],
                'branch_id': task['branch_id'],
                'display_id': task['display_id'],
                'title': task['title'],
                'status': task['status'],
                'priority': task['priority'],
                'assignees': task.get('assignees', []),
            }
    if msg['canvas_page_id']:
        message['doc_ref'] = await canvas_page_model.find_by_id_simple(msg['canvas_page_id'], session)
    if msg['issue_id']:
        issue = await issue_model.find_by_id_simple(msg['issue_id'], session)
        if issue:
            message['issue_ref'] = {
                'issue_id': issue['issue_id'],
                'task_id': issue['task_id'],
                'branch_id': issue['branch_id'],
                'display_id': issue['display_id'],
                'title': issue['title'],
                'status': issue['status'],
            }
    return {'type': 'new_message', 'room_id': msg['room_id'], 'message': message}


async def _push_chat(message, member_ids, mentions):
    try:
        for uid, event in mentions.items():
            await notification_service.push_notification_to_offline(uid, event['notification'], db=None)
        await notification_service.push_chat_to_offline(
            message['room_id'], message['sender_id'], message['sender_name'], message['content'],
            db=None, member_ids=member_ids, task_ref=message['task_ref'], doc_ref=message['doc_ref'],
            issue_ref=message['issue_ref'], attachments=message['attachments'])
    except Exception:
        logger.exception("Chat push failed for message %s", message['message_id'])


def _verify_token(token: str) -> dict | None:
    """JWT 토큰 검증"""
    try:
        payload = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
        if payload.get('user_id'):
            return payload
    except Exception:
        pass
    return None


@router.websocket("/ws/chat")
async def websocket_chat(ws: WebSocket):
    """채팅 WebSocket 엔드포인트"""
    if await reject_ws_if_forbidden_origin(ws):  # SEC-39: cross-site WebSocket hijacking 차단
        return
    # 쿠키에서 JWT 인증
    token = ws.cookies.get(COOKIE_NAME, '')
    payload = _verify_token(token)
    if not payload:
        await ws.close(code=4001, reason="Unauthorized")
        return

    user_id = payload['user_id']
    username = payload.get('username', '')

    # 첫 연결인지 확인 (멀티탭 대응: 기존 연결 0개일 때만 online broadcast)
    was_offline = not manager.is_online(user_id)
    await manager.connect(user_id, ws)

    if was_offline:
        await manager.broadcast_to_all({
            'type': 'presence',
            'user_id': user_id,
            'status': 'online',
        })

    # 토큰 만료 직전 서버가 선제 종료 → 클라(Layout)가 새 쿠키로 재연결(SEC-29)
    expiry_task = schedule_token_expiry_close(ws, payload)

    # 보낸 사람 아바타 — 연결당 1회만 조회해 모든 메시지 broadcast에 재사용
    # (라이브 메시지가 reload 후 find_by_room 결과와 같은 아바타를 갖도록)
    avatar = None

    try:
        if ws.query_params.get('chat_retry') == '1':
            await ws.send_text(json.dumps({'type': 'chat_ready', 'user_id': user_id}))
        while True:
            raw = await ws.receive_text()
            if len(raw) > WS_MAX_MESSAGE_BYTES:  # SEC-20: 대형 메시지 차단
                await ws.close(code=1009, reason="Message too large")
                break
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue

            if not isinstance(data, dict):
                continue
            action = data.get('action')

            if action == 'send_message':
                sent = _parse_message(data)
                if not sent:
                    continue

                mentions = {}
                async with db.transactional_session() as session:
                    member_ids = await member_model.find_ids_by_room(sent.room_id, session)
                    if user_id not in member_ids:
                        continue
                    msg = await message_model.create(
                        sent.room_id, user_id, sent.content, session, task_id=sent.task_id,
                        canvas_page_id=sent.canvas_page_id, issue_id=sent.issue_id,
                        client_message_id=sent.client_message_id, request_hash=_request_hash(sent))
                    if msg is None:
                        continue

                    if avatar is None:
                        sender = await user_model.find_by_id(user_id, session) or {}
                        avatar = {'avatar_url': sender.get('avatar_url'), 'avatar_color': sender.get('avatar_color')}

                    if msg['created']:
                        if sent.attachments:
                            await attachment_model.bulk_create(
                                msg['message_id'], [file.model_dump() for file in sent.attachments], session)
                        for uid in sent.mentioned_user_ids:
                            # 새 대화에서 수신자를 바꾸면 입력 중이던 멘션이 남을 수 있다.
                            if uid not in member_ids:
                                continue
                            event = await notification_service.store_notification(
                                uid, 'chat_mention', user_id, 'chatMention', None,
                                'chat_room', sent.room_id, session, actor=username)
                            if event:
                                mentions[uid] = event

                    attachments = []
                    if sent.attachments:
                        saved = await attachment_model.find_by_message_ids([msg['message_id']], session)
                        attachments = saved[msg['message_id']]
                    event = await _message_event(msg, username, avatar, attachments, session)

                # new_message는 작성자가 초안을 지우는 신호다. 커밋 뒤에만 보낸다.
                if not msg['created']:
                    await ws.send_text(json.dumps(event, default=str))
                    continue
                for uid in member_ids:
                    await manager.send_to_user(uid, event)
                for uid, notification in mentions.items():
                    await manager.send_to_user(uid, notification)

                # 소켓이 닫혀도 커밋한 메시지의 푸시 작업은 완료될 때까지 유지한다.
                task = asyncio.create_task(_push_chat(event['message'], member_ids, mentions))
                _push_tasks.add(task)
                task.add_done_callback(_push_tasks.discard)

            elif action == 'mark_read':
                room_id = data.get('room_id')
                if not room_id:
                    continue

                async with db.transactional_session() as session:
                    await member_model.update_last_read(room_id, user_id, session)

                    # 상대방에게 읽음 알림 전송
                    await manager.broadcast_to_room(room_id, {
                        'type': 'mark_read',
                        'room_id': room_id,
                        'user_id': user_id,
                        'last_read_at': str(datetime.now(timezone.utc)),
                    }, session)

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("Chat socket failed (%s)", type(exc).__name__)
    finally:
        if expiry_task:
            expiry_task.cancel()
        # 정상 종료·끊김·예외·크기초과(break) 모든 경로에서 연결 정리(중복 제거)
        manager.disconnect(user_id, ws)
        if not manager.is_online(user_id):
            await manager.broadcast_to_all({
                'type': 'presence',
                'user_id': user_id,
                'status': 'offline',
            })
