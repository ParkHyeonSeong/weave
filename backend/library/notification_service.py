import asyncio
import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

import db_engine
from core.model import chat_member as member_model
from core.model import notification as noti_model
from core.model import user as user_model
from core.model import push_subscription as push_sub_model
from library import messages
from library.locale_prefs import normalize_language_region
from library.ws_manager import manager
from config import VAPID_PRIVATE_KEY, VAPID_SUBJECT

logger = logging.getLogger(__name__)


@asynccontextmanager
async def _push_session(db: AsyncSession | None):
    # 채팅은 커밋 후 별도 작업에서 보낸다. 외부 응답을 기다리는 동안 DB 연결을 점유하지 않는다.
    if db is None:
        async with db_engine.transactional_session() as session:
            yield session
    else:
        yield db


async def _send_web_push(user_id: int, title: str, link: str, db: AsyncSession | None):
    """WebSocket 연결이 없는 사용자에게 Web Push 전송"""
    if not VAPID_PRIVATE_KEY:
        return

    async with _push_session(db) as session:
        subscriptions = await push_sub_model.find_by_user(user_id, session)
    if not subscriptions:
        return

    from pywebpush import webpush, WebPushException

    payload = json.dumps({
        'title': 'Weave',
        'body': title,
        'url': link or '/',
        'icon': '/icons/weave-192.png',
    })

    for sub in subscriptions:
        try:
            await asyncio.to_thread(
                webpush,
                subscription_info={
                    'endpoint': sub['endpoint'],
                    'keys': {'p256dh': sub['p256dh'], 'auth': sub['auth']},
                },
                data=payload,
                vapid_private_key=VAPID_PRIVATE_KEY,
                vapid_claims={'sub': VAPID_SUBJECT},
            )
        except WebPushException as e:
            if e.response and e.response.status_code in (404, 410):
                # 구독 만료 -> 삭제
                async with _push_session(db) as session:
                    await push_sub_model.delete_by_endpoint(sub['endpoint'], session)
            else:
                logger.warning(f"Web Push failed: {e}")
        except Exception as e:
            logger.warning(f"Web Push error: {e}")


def chat_push_url(room_id: int) -> str:
    """채팅 Web Push를 눌렀을 때 열 주소. 앱(Layout)이 ?chat= 을 읽어 그 방을 연다.

    push 전용이다 — 채팅 멘션 알림 **행**의 link는 비워 둔다. link가 있으면 종 알림 클릭이
    그 주소로 페이지를 옮겨(Header) 보던 화면을 떠나게 된다.
    """
    return f'/?chat={room_id}'


async def recipient_locale(user_id: int, db: AsyncSession) -> str:
    """수신자의 표시 언어. 설정이 없거나 손상됐으면 en."""
    region = normalize_language_region(await user_model.get_language_region(user_id, db))
    return messages.normalize_locale(region['locale'] if region else None)


async def store_notification(user_id: int, ntype: str, actor_id: int, message_key: str,
                             link: str | None, entity_type: str, entity_id: int, db: AsyncSession,
                             **params) -> dict | None:
    """알림을 저장하고 전달할 이벤트를 반환한다. 본인은 제외한다.

    문구는 **수신자 언어**로 렌더한다(title). 동시에 payload에 {key, params}를 남겨,
    사용자가 나중에 언어를 바꾸면 프런트가 같은 키로 다시 렌더할 수 있게 한다 —
    공유 활동을 생성 시점의 한 언어로 굳히지 않기 위해서다.
    """
    if user_id == actor_id:
        return

    locale = await recipient_locale(user_id, db)
    title = messages.render(locale, f'notifications.{message_key}', **params)
    payload = {'key': message_key, 'params': params}

    noti_id = await noti_model.create(user_id, ntype, actor_id, title, link,
                                      entity_type, entity_id, db, payload=payload)
    unread = await noti_model.count_unread(user_id, db)

    # actor 조회 (이름 + 아바타) — 라이브 payload를 reload 후(find_by_user)와 동일하게
    actor_name = None
    actor_avatar_url = None
    actor_avatar_color = None
    if actor_id:
        actor = await user_model.find_by_id(actor_id, db)
        if actor:
            actor_name = actor['username']
            actor_avatar_url = actor.get('avatar_url')
            actor_avatar_color = actor.get('avatar_color')

    return {
        'type': 'notification',
        'notification': {
            'notification_id': noti_id,
            'type': ntype,
            'actor_id': actor_id,
            'actor_name': actor_name,
            'actor_avatar_url': actor_avatar_url,
            'actor_avatar_color': actor_avatar_color,
            'title': title,
            'payload': payload,
            'link': link,
            'entity_type': entity_type,
            'entity_id': entity_id,
            'is_read': False,
            'created_at': str(datetime.now(timezone.utc)),
        },
        'unread_count': unread,
    }


async def push_notification_to_offline(user_id: int, notification: dict, db: AsyncSession | None):
    if user_id not in manager.active_connections:
        push_link = notification['link']
        if not push_link and notification['entity_type'] == 'chat_room':
            push_link = chat_push_url(notification['entity_id'])
        try:
            await _send_web_push(user_id, notification['title'], push_link, db)
        except Exception as e:
            logger.warning(f"Web Push fallback failed: {e}")


async def notify(user_id: int, ntype: str, actor_id: int, message_key: str,
                 link: str, entity_type: str, entity_id: int, db: AsyncSession,
                 **params):
    event = await store_notification(user_id, ntype, actor_id, message_key, link,
                                     entity_type, entity_id, db, **params)
    if event:
        await manager.send_to_user(user_id, event)
        await push_notification_to_offline(user_id, event['notification'], db)


async def notify_bulk(user_ids: list[int], ntype: str, actor_id: int, message_key: str,
                      link: str, entity_type: str, entity_id: int, db: AsyncSession,
                      **params):
    """여러 수신자에게 일괄 알림 (actor 제외, 중복 제거).

    수신자마다 언어가 다를 수 있으므로 문구는 notify()가 각자의 언어로 만든다.
    """
    for uid in set(user_ids):
        await notify(uid, ntype, actor_id, message_key, link, entity_type, entity_id, db, **params)


def chat_fallback_key(*, task_ref=None, doc_ref=None, issue_ref=None, attachments=None) -> str:
    """본문이 빈 메시지의 폴백 문구 키. 무엇을 공유했는지만 구분한다.

    ws_chat은 텍스트가 없어도 ref나 첨부가 있으면 정상 메시지로 받으므로, 그 경우
    '새 메시지'보다 무엇이 왔는지 알려주는 편이 낫다.
    """
    if task_ref:
        return 'chat.sharedTask'
    if doc_ref:
        return 'chat.sharedDocument'
    if issue_ref:
        return 'chat.sharedIssue'
    if attachments:
        return 'chat.sharedAttachment'
    return 'chat.newMessage'


async def push_chat_to_offline(room_id: int, sender_id: int, sender_name: str,
                               content: str, db: AsyncSession | None,
                               task_ref=None, doc_ref=None, issue_ref=None, attachments=None,
                               member_ids: list[int] | None = None):
    """오프라인 채팅방 멤버에게 Web Push 전송 (DB 알림 저장 없이 push만).

    본문이 있으면 **사용자가 입력한 내용 그대로** 보낸다(번역·변형 금지).
    본문이 없을 때만 수신자 언어의 폴백 문구를 쓴다 — 예전엔 영어 한 문장으로 굳어 있어
    한국어 사용자가 첨부·참조만 받으면 영어 push를 봤다.
    """
    if member_ids is None:
        async with _push_session(db) as session:
            member_ids = await member_model.find_ids_by_room(room_id, session)

    fallback_key = None if content else chat_fallback_key(
        task_ref=task_ref, doc_ref=doc_ref, issue_ref=issue_ref, attachments=attachments)

    for uid in member_ids:
        if uid == sender_id:
            continue
        # WebSocket 연결이 없는 멤버에게만 push
        if uid not in manager.active_connections:
            try:
                if fallback_key is None:
                    body = f'{sender_name}: {content}'
                else:
                    async with _push_session(db) as session:
                        locale = await recipient_locale(uid, session)
                    body = f'{sender_name}: {messages.render(locale, fallback_key)}'
                await _send_web_push(uid, body, chat_push_url(room_id), db)
            except Exception as e:
                logger.warning(f"Chat push failed for user {uid}: {e}")
