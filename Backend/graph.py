from typing_extensions import TypedDict
from openai import OpenAI
from typing import Literal
from dotenv import load_dotenv
from langgraph.graph import StateGraph, START, END
from pydantic import BaseModel
import smtplib
from email.mime.text import MIMEText
import os
import re
load_dotenv()
client = OpenAI()

MessageCategory = Literal["coding", "general", "mail", "whatsapp"]

class ClassifyMessageResponse(BaseModel):
     category: MessageCategory

class CodeAccuracyResponse(BaseModel):
    accuracy_percentage : str

class state(TypedDict):
    user_query: str 
    llm_res: str | None
    accuracy_percentage: str | None
    message_category: MessageCategory | None 
    mail_to: str | None
    mail_subject: str | None
    mail_body: str | None
    whatsapp_to: str | None
    whatsapp_message: str | None

class MailFields(BaseModel):
    to: str
    subject: str
    body: str

class WhatsAppFields(BaseModel):
    to: str        
    message: str


def classify_message(state: state):
    print('⚠️ Classify the message')

    query = state['user_query']

    SYSTEM_PROMPT = ''' 
    You are an AI assistant and your job is to classify 
    if the user asked a question related to code, a question 
    regarding sending an email, sending a WhatsApp message, or a general query.

    Return the response in the specified JSON schema format.
    '''
    response = client.beta.chat.completions.parse(
        model="gpt-4.1-nano", 
        response_format=ClassifyMessageResponse,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": query},
        ]
    )

    category = response.choices[0].message.parsed.category
    state["message_category"] = category

    return state

def route_query(state: state) -> Literal['general_query', 'coding_query', 'mail_sent', 'whatsapp_sent']:
    print('⚠️ Routing query')
    category = state['message_category']
    
    if category == 'coding':
        return 'coding_query'
    elif category == 'mail':
        return 'mail_sent'
    elif category == 'whatsapp':
        return 'whatsapp_sent'
    else:
        return 'general_query'

def generl_query(state: state):
    print("⚠️ general_query")
    query = state["user_query"]

    response = client.chat.completions.create(
        model="gpt-4o-mini", 
        messages=[
            {"role": "user", "content": query}
        ]
    )

    state["llm_res"] = response.choices[0].message.content

    return state

def coding_query(state: state):
    print("⚠️ coding_query")
    query = state["user_query"]

    SYSTEM_PROMPT = """
        You are a Coding Expert Agent and you job is only to solve the coding questions
        and you have to give the respoenses in the proper formatting.
    """

    response = client.chat.completions.create(
        model="gpt-4.1",
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": query}
        ]
    )

    state["llm_res"] = response.choices[0].message.content

    return state

def coding_validating_query(state: state):
    print("⚠️ coding_validate_query")
    query = state["user_query"]
    llm_code = state["llm_res"]

    SYSTEM_PROMPT = f"""
        You are expert in calculating accuracy of the code according to the question.
        Return the percentage of accuracy

        User Query: {query}
        Code: {llm_code}
    """

    response = client.beta.chat.completions.parse(
        model="gpt-4.1",
        response_format=CodeAccuracyResponse,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": query},
        ]
    )

    state["accuracy_percentage"] = response.choices[0].message.parsed.accuracy_percentage
    return state

def mail_sent_query(state: state):
    print('⚠️ Sending the mail')

    to = state.get("mail_to")
    subject = state.get("mail_subject")
    body = state.get("mail_body")

    if not to or not re.match(r"[^@]+@[^@]+\.[^@]+", to):
        state["llm_res"] = f"Invalid or missing recipient email: {to}"
        return state
    
    if not to or not subject or not body:
        state["llm_res"] = "Missing mail_to, mail_subject, or mail_body in state"
        return state

    try:
        msg = MIMEText(body)
        msg["Subject"] = subject
        msg["From"] = os.getenv("GMAIL_ADDRESS")
        msg["To"] = to

        with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
            server.login(os.getenv("GMAIL_ADDRESS"), os.getenv("GMAIL_APP_PASSWORD"))
            server.send_message(msg)

        state["llm_res"] = f"Email sent to {to}"
    except smtplib.SMTPAuthenticationError:
        state["llm_res"] = "Gmail authentication failed — check app password"
    except Exception as e:
        state["llm_res"] = f"Failed to send email: {e}"
    return state

def extract_mail_fields(state: state):
    print('⚠️ Extracting mail fields')
    query = state["user_query"]

    SYSTEM_PROMPT = """
        Extract the recipient email address, subject, and body from the user's request.
        - The recipient email must be an actual email address explicitly present in the query.
        - If subject is not explicitly stated, generate a short, relevant one.
        - If body is not explicitly stated, write a reasonable one based on the query's intent.
    """

    try:
        response = client.beta.chat.completions.parse(
            model="gpt-4.1",
            response_format=MailFields,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": query},
            ]
        )
        mail = response.choices[0].message.parsed

        state["mail_to"] = mail.to
        state["mail_subject"] = mail.subject
        state["mail_body"] = mail.body

    except Exception as e:
        state["llm_res"] = f"Couldn't extract mail fields: {e}"
        state["mail_to"] = None
        state["mail_subject"] = None
        state["mail_body"] = None

    return state

def extract_whatsapp_fields(state: state):
    print('⚠️ Extracting WhatsApp fields')
    query = state["user_query"]

    SYSTEM_PROMPT = """
        Extract the recipient's phone number and the message to send from the user's request.
        - The phone number must be explicitly present in the query, in international format if possible.
        - If the message isn't explicit, write a reasonable one based on the query's intent.
    """

    try:
        response = client.beta.chat.completions.parse(
            model="gpt-4.1",
            response_format=WhatsAppFields,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": query},
            ]
        )
        wa = response.choices[0].message.parsed
        state["whatsapp_to"] = wa.to
        state["whatsapp_message"] = wa.message
    except Exception as e:
        state["llm_res"] = f"Couldn't extract WhatsApp fields: {e}"

    return state

def send_whatsapp(state: state):
    print('⚠️ Sending WhatsApp message')
    from twilio.rest import Client

    to = state.get("whatsapp_to")
    message = state.get("whatsapp_message")

    if not to or not message:
        state["llm_res"] = "Missing whatsapp_to or whatsapp_message in state"
        return state

    try:
        twilio_client = Client(os.getenv("TWILIO_SID"), os.getenv("TWILIO_AUTH_TOKEN"))
        twilio_client.messages.create(
            from_="whatsapp:+14155238886",  
            body=message,
            to=f"whatsapp:{to}"
        )
        state["llm_res"] = f"WhatsApp message sent to {to}"
    except Exception as e:
        state["llm_res"] = f"Failed to send WhatsApp message: {e}"

    return state

graph_builder = StateGraph(state)
#Adding all the nodes..
graph_builder.add_node('classify_message',classify_message)
graph_builder.add_node('general_query',generl_query)
graph_builder.add_node('coding_query',coding_query)
graph_builder.add_node('coding_validate_query',coding_validating_query)
graph_builder.add_node('mail_sent_query',mail_sent_query)
graph_builder.add_node('extract_mail_fields',extract_mail_fields)
graph_builder.add_node('extract_whatsapp_fields', extract_whatsapp_fields)
graph_builder.add_node('send_whatsapp', send_whatsapp)
#Adding all the edges..
graph_builder.add_edge(START,'classify_message')
graph_builder.add_conditional_edges(
    'classify_message',
    route_query,
    {
        "coding_query": "coding_query",
        "general_query": "general_query",
        "mail_sent": "extract_mail_fields",
        "whatsapp_sent": "extract_whatsapp_fields",
    }
)
graph_builder.add_edge("general_query", END)
graph_builder.add_edge("coding_query", "coding_validate_query")
graph_builder.add_edge("coding_validate_query", END)
graph_builder.add_edge("extract_mail_fields", "mail_sent_query")
graph_builder.add_edge("mail_sent_query", END)
graph_builder.add_edge("extract_whatsapp_fields", "send_whatsapp")
graph_builder.add_edge("send_whatsapp", END)

graph = graph_builder.compile()

def main():
    user = input("> ")

    _state: state = {
        "user_query": user,
        "llm_res": None,
        "accuracy_percentage": None,
        "message_category": None,
        "mail_to": None,
        "mail_subject": None,
        "mail_body": None,
    }

    for event in graph.stream(_state):
        print("Event", event)


if __name__ == "__main__":
    main()