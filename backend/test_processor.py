
import cv2

from processor import convert_frame

video = cv2.VideoCapture("python-reference/eye.mp4")

success, frame = video.read()

if not success:
    raise RuntimeError("Could not read video.")

# Colour output
colour = convert_frame(frame, columns=110, mode="color")
colour.save("backend/test_colour.png")

# Black and white output
bw = convert_frame(frame, columns=110, mode="bw")
bw.save("backend/test_bw.png")

video.release()

print("Both ASCII images generated successfully!")
