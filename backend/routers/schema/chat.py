from typing import Annotated, List, Optional
from uuid import UUID

from pydantic import AfterValidator, BaseModel, Field, field_validator


def _require_retry_id(value):
    # 구 탭은 필드를 생략한다. 명시적으로 보낸 null을 번호 없는 새 요청으로 저장하지 않는다.
    if value is None:
        raise ValueError('retry ID must be a UUID')
    return value


_RetryId = Annotated[UUID | None, AfterValidator(_require_retry_id)]
_Id = Annotated[int, Field(strict=True, gt=0, le=2147483647)]


class ChatRoomCreate(BaseModel):
    room_type: str = 'dm'
    room_name: Optional[str] = None
    member_ids: List[int]
    client_room_id: _RetryId = None

    @field_validator('room_type')
    @classmethod
    def validate_room_type(cls, v):
        if v not in ('dm', 'group'):
            raise ValueError('room_type must be "dm" or "group"')
        return v


class ChatRoomRename(BaseModel):
    room_name: str

    @field_validator('room_name')
    @classmethod
    def validate_room_name(cls, v):
        v = v.strip()
        if not v:
            raise ValueError('room_name must not be empty')
        if len(v) > 200:
            raise ValueError('room_name must be 200 characters or fewer')
        return v


class ChatAttachmentSend(BaseModel):
    file_url: str = Field(alias='url')
    file_name: str = Field(min_length=1, max_length=500)
    file_type: str = Field(default='application/octet-stream', min_length=1, max_length=100)
    file_size: int = Field(default=0, strict=True, ge=0)


class ChatMessageSend(BaseModel):
    room_id: _Id
    client_message_id: _RetryId = None
    content: str = ''
    task_id: _Id | None = None
    canvas_page_id: _Id | None = None
    issue_id: _Id | None = None
    mentioned_user_ids: list[_Id] = Field(default_factory=list)
    attachments: list[ChatAttachmentSend] = Field(default_factory=list, max_length=10)

    @field_validator('content')
    @classmethod
    def trim_content(cls, value):
        return value.strip()

    @field_validator('mentioned_user_ids')
    @classmethod
    def unique_mentions(cls, value):
        return sorted(set(value))
