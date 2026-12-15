"""메신저 방 생성 및 전송 재시도 번호

Revision ID: 066
Revises: 065
Create Date: 2026-12-15
"""
import sqlalchemy as sa
from alembic import op

revision = '066'
down_revision = '065'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('chat_message', sa.Column('client_message_id', sa.UUID(), nullable=True))
    op.add_column('chat_message', sa.Column('request_hash', sa.LargeBinary(), nullable=True))
    op.create_index('uq_chat_message_retry', 'chat_message', ['sender_id', 'client_message_id'],
                    unique=True, postgresql_where=sa.text('client_message_id IS NOT NULL'))
    op.add_column('chat_room', sa.Column('client_room_id', sa.UUID(), nullable=True))
    op.create_index('uq_chat_room_retry', 'chat_room', ['created_by', 'client_room_id'],
                    unique=True, postgresql_where=sa.text('client_room_id IS NOT NULL'))


def downgrade() -> None:
    op.drop_index('uq_chat_room_retry', table_name='chat_room')
    op.drop_column('chat_room', 'client_room_id')
    op.drop_index('uq_chat_message_retry', table_name='chat_message')
    op.drop_column('chat_message', 'request_hash')
    op.drop_column('chat_message', 'client_message_id')
