import os
import numpy as np
import cv2
import face_recognition
from flask import Flask, request, jsonify
from flask_cors import CORS
from supabase import create_client, Client
from dotenv import load_dotenv
import base64
import datetime

load_dotenv()

app = Flask(__name__)
CORS(app)

# Supabase configuration
url: str = os.environ.get("VITE_SUPABASE_URL")
key: str = os.environ.get("VITE_SUPABASE_ANON_KEY")

if not url or not key:
    print("Warning: Supabase configuration missing. Backend operations will fail.")
    supabase = None
else:
    supabase: Client = create_client(url, key)

def get_encoding_from_image(image_data):
    # Decode base64 image
    encoded_data = image_data.split(',')[1]
    nparr = np.frombuffer(base64.b64decode(encoded_data), np.uint8)
    img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
    
    # Convert to RGB (face_recognition uses RGB)
    rgb_img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    
    # Find face encodings
    encodings = face_recognition.face_encodings(rgb_img)
    if len(encodings) > 0:
        return encodings[0].tolist()
    return None

@app.route('/api/register', methods=['POST'])
def register_student():
    data = request.json
    name = data.get('name')
    email = data.get('email')
    image_data = data.get('image')
    
    encoding = get_encoding_from_image(image_data)
    if not encoding:
        return jsonify({"error": "No face detected in image"}), 400
    
    # Store in Supabase
    try:
        response = supabase.table('students').insert({
            "name": name,
            "email": email,
            "face_encoding": encoding
        }).execute()
        return jsonify({"message": "Student registered successfully", "data": response.data}), 201
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/api/attendance', methods=['POST'])
def mark_attendance():
    data = request.json
    image_data = data.get('image')
    
    current_encoding = get_encoding_from_image(image_data)
    if not current_encoding:
        return jsonify({"error": "No face detected"}), 400
    
    # Fetch all students
    try:
        students = supabase.table('students').select("*").execute().data
        
        best_match = None
        min_distance = 0.6 # Threshold
        
        for student in students:
            stored_encoding = np.array(student['face_encoding'])
            distance = face_recognition.face_distance([stored_encoding], np.array(current_encoding))[0]
            
            if distance < min_distance:
                min_distance = distance
                best_match = student
        
        if best_match:
            # Log attendance
            supabase.table('attendance').insert({
                "student_id": best_match['id'],
                "status": "present",
                "timestamp": datetime.datetime.now().isoformat()
            }).execute()
            return jsonify({"message": f"Attendance marked for {best_match['name']}", "student": best_match}), 200
        else:
            return jsonify({"error": "Student not recognized"}), 404
            
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/api/occupancy', methods=['POST'])
def update_occupancy():
    data = request.json
    count = data.get('count')
    
    try:
        supabase.table('occupancy_logs').insert({
            "count": count,
            "timestamp": datetime.datetime.now().isoformat()
        }).execute()
        return jsonify({"message": "Occupancy updated"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/api/dashboard-data', methods=['GET'])
def get_dashboard_data():
    try:
        # Get latest occupancy
        occupancy = supabase.table('occupancy_logs').select("*").order("timestamp", desc=True).limit(1).execute().data
        # Get today's attendance
        today = datetime.date.today().isoformat()
        attendance = supabase.table('attendance').select("*, students(name)").gte("timestamp", today).execute().data
        
        return jsonify({
            "current_occupancy": occupancy[0]['count'] if occupancy else 0,
            "attendance_count": len(attendance),
            "recent_attendance": attendance[-5:] if attendance else []
        }), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000)
