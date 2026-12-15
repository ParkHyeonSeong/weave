from fastapi import APIRouter, Request, Depends, Query, UploadFile, File
from sqlalchemy.ext.asyncio import AsyncSession

from .schema import chat as chat_schema
from core.controller import chat as chat_controller
from core.controller import chat_upload
from library.validator import require_login
from library.ws_manager import manager
import db_engine as db

router = APIRouter()


# 작성창이 응답의 방 번호를 다음 재시도에도 사용하므로 커밋 전에 응답을 보내면 안 된다.
@router.post("", summary="채팅방 생성", dependencies=[Depends(require_login)])
async def create_room(request: Request, body: chat_schema.ChatRoomCreate,
                      session: AsyncSession = Depends(db.session, scope='function')):
    return await chat_controller.create_room(body, request, session)


@router.get("", summary="내 채팅방 목록", dependencies=[Depends(require_login)])
async def list_rooms(request: Request, session: AsyncSession = Depends(db.session)):
    return await chat_controller.get_rooms(request, session)


@router.post("/upload", summary="채팅 파일 업로드", dependencies=[Depends(require_login)])
async def upload_file(request: Request, room_id: int = Query(...), file: UploadFile = File(...),
                      session: AsyncSession = Depends(db.session)):
    return await chat_upload.upload(room_id, file, request, session)


@router.get("/task-search", summary="채팅용 Task 검색",
            dependencies=[Depends(require_login)])
async def search_tasks(request: Request,
                       q: str = Query('', max_length=100),
                       mode: str = Query('my'),
                       limit: int = Query(50, ge=1, le=200),
                       offset: int = Query(0, ge=0),
                       session: AsyncSession = Depends(db.session)):
    return await chat_controller.search_tasks(q, mode, request, session, limit, offset)


@router.get("/doc-search", summary="채팅용 문서 검색",
            dependencies=[Depends(require_login)])
async def search_docs(request: Request,
                      q: str = Query('', max_length=100),
                      session: AsyncSession = Depends(db.session)):
    return await chat_controller.search_docs(q, request, session)


@router.get("/issue-search", summary="채팅용 이슈 검색",
            dependencies=[Depends(require_login)])
async def search_issues(request: Request,
                        q: str = Query('', max_length=100),
                        session: AsyncSession = Depends(db.session)):
    return await chat_controller.search_issues(q, request, session)


@router.get("/mention-search", summary="@멘션 사용자 검색",
            dependencies=[Depends(require_login)])
async def mention_search(request: Request,
                         q: str = Query('', max_length=100),
                         room_id: int = Query(None),
                         branch_id: int = Query(None),
                         canvas_id: int = Query(None),
                         session: AsyncSession = Depends(db.session)):
    return await chat_controller.search_mentions(q, request, session,
                                                  room_id=room_id, branch_id=branch_id,
                                                  canvas_id=canvas_id)


@router.get("/users", summary="전체 사용자 목록", dependencies=[Depends(require_login)])
async def list_users(session: AsyncSession = Depends(db.session)):
    return await chat_controller.get_users(session)


@router.get("/online", summary="접속 중인 사용자 목록", dependencies=[Depends(require_login)])
async def online_users():
    return {'status': True, 'user_ids': manager.get_online_user_ids()}


@router.get("/{room_id}/messages", summary="채팅방 메시지 목록",
            dependencies=[Depends(require_login)])
async def list_messages(room_id: int, request: Request,
                        limit: int = Query(50, ge=1, le=100),
                        offset: int = Query(0, ge=0),
                        session: AsyncSession = Depends(db.session)):
    return await chat_controller.get_messages(room_id, request, session, limit, offset)


@router.patch("/{room_id}/name", summary="채팅방 이름 변경",
              dependencies=[Depends(require_login)])
async def rename_room(room_id: int, request: Request,
                      body: chat_schema.ChatRoomRename,
                      session: AsyncSession = Depends(db.session)):
    return await chat_controller.rename_room(room_id, body, request, session)
