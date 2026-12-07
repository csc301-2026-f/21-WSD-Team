# SPDX-FileCopyrightText: 2026 Wise Storage Director contributors
# SPDX-License-Identifier: GPL-3.0-only
from flask import Flask, jsonify, request
from .response import success_response, fail_response
from datetime import datetime
from .service import CoreError
import os

def is_valid_utc(value):
    """
    Check whether a value is a valid UTC ISO 8601 timestamp.
    """
    try:
        time = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return time.tzinfo is not None and time.utcoffset().total_seconds() == 0
    except (ValueError, AttributeError):
        return False

def create_http_api(core_service):
    http_api= Flask(__name__)

    @http_api.get("/api/v1/OS")
    def get_OS():
        system = core_service.getOS()
        data = {"os":system}
        response = success_response(data)
        return jsonify(response)

    @http_api.get("/api/v1/devices")
    def get_all_devices():
        all_devices = core_service.get_devices()
        response = success_response(all_devices)
        return jsonify(response)

    @http_api.get("/api/v1/metrics/latest")
    def get_all_device_metrics():
        all_device_metrics = core_service.get_current_device_metrics()
        response = success_response(all_device_metrics)
        return jsonify(response)

    @http_api.get("/api/v1/processes/latest")
    def get_all_process_metrics():
        all_process_metrics = core_service.get_current_process_activity()
        response = success_response(all_process_metrics)
        return jsonify(response)

    @http_api.get("/api/v1/recommendations")
    def get_all_recommendations():
        mode = request.args.get("mode")
        all_recommendations = core_service.get_recommendations(mode)
        response = success_response(all_recommendations)
        return jsonify(response)

    @http_api.post("/api/v1/recommendations/refresh")
    def refresh_recommendation():
        mode = request.args.get("mode")
        recommendations = core_service.refresh_recommendation(mode)
        response = success_response(recommendations)
        return jsonify(response)

    @http_api.get("/api/v1/capabilities")
    def get_capabilities():
        capabilities = core_service.get_capabilities()
        response = success_response(capabilities)
        return jsonify(response)

    @http_api.get("/api/v1/processes/history")
    def get_process_history():
        process_instance_id = request.args.get("process_instance_id")
        start_utc = request.args.get("start_utc")
        end_utc = request.args.get("end_utc")
        bucket_seconds = request.args.get("bucket_seconds")
        if process_instance_id is None or start_utc is None or end_utc is None:
            response = fail_response("INVALID_REQUEST", "Missing required parameter")
            return jsonify(response), 400
        if not is_valid_utc(start_utc) or not is_valid_utc(end_utc):
            response = fail_response("INVALID_REQUEST", "Invalid UTC time format")
            return jsonify(response), 400
        start_time = datetime.fromisoformat(start_utc.replace("Z", "+00:00"))
        end_time = datetime.fromisoformat(end_utc.replace("Z", "+00:00"))
        if start_time > end_time:
            response = fail_response("INVALID_REQUEST", "Invalid time range")
            return jsonify(response), 400
        if bucket_seconds is not None:
            try:
                bucket_seconds = int(bucket_seconds)
            except ValueError:
                response = fail_response("INVALID_REQUEST", "Invalid bucket seconds")
                return jsonify(response), 400
            if bucket_seconds <= 0:
                response = fail_response("INVALID_REQUEST", "Invalid bucket seconds")
                return jsonify(response), 400
        process_history = core_service.get_historical_process_activity(
            [process_instance_id],
            start_utc,
            end_utc,
            bucket_seconds)
        response = success_response(process_history)
        return jsonify(response)

    @http_api.get("/api/v1/files/activity/latest")
    def get_latest_file_activity():
        latest_activity = core_service.get_current_file_activity()
        response = success_response(latest_activity)
        return jsonify(response)

    @http_api.post("/api/v1/actions/execute")
    def execute_move_action():
        action = request.get_json()
        file_path = action.get("file_path")
        destination_mount = action.get("destination_mount")
        recommendation_id = action.get("recommendation_id")

        try:
            move_id = core_service.execute_movement(
                file_path, destination_mount, recommendation_id
            )
        except ValueError as error:
            response = fail_response("INVALID_DESTINATION", str(error))
            return jsonify(response), 400
        if isinstance(move_id, CoreError):
            response = fail_response("INVALID_MOVEMENT", move_id.code)
            return jsonify(response)
        response = success_response(move_id)
        return jsonify(response)

    @http_api.post("/api/v1/actions/copy")
    def execute_copy_action():
        action = request.get_json()
        file_path = action.get("file_path")
        destination_mount = action.get("destination_mount")
        recommendation_id = action.get("recommendation_id")
        copy_id = core_service.execute_copy(file_path, destination_mount, recommendation_id)
        if isinstance(copy_id, CoreError):
            response = fail_response("INVALID_COPY", copy_id.code)
            return jsonify(response)
        response = success_response(copy_id)
        return jsonify(response)

    @http_api.post("/api/v1/actions/cancel")
    def execute_cancel_action():
        action = request.get_json()
        action_id = action.get("action_id")
        result = core_service.execute_cancel(action_id)
        response = success_response(result)
        return jsonify(response)

    @http_api.get("/api/v1/actions/<action_id>")
    def get_action_status(action_id):
        status = core_service.get_action_status(action_id)
        response = success_response(status)
        return jsonify(response)

    @http_api.post("/api/v1/files/subscriptions")
    def track_file_folder():
        action = request.get_json()
        path = action.get("path")
        if os.path.isfile(path):
            file = core_service.track_file(path)
        elif os.path.isdir(path):
            file = core_service.track_folder(path)
        else:
            response = fail_response("INVALID_PATH", "Tracking path is invalid")
            return jsonify(response)
        response = success_response(path)
        return jsonify(response)

    @http_api.delete("/api/v1/files/subscriptions")
    def untrack_file_folder():
        action = request.get_json()
        path = action.get("path")
        if os.path.isfile(path):
            file = [file for file in core_service.agent.list_tracked_files() if file.absolute_path == path]
            if not file:
                response = fail_response("NOT_FOUND", "File is not tracked")
                return jsonify(response)
            core_service.untrack_file(file[0])
        elif os.path.isdir(path):
            folder = core_service.track_folders[path]
            core_service.untrack_folder(folder)
        else:
            response = fail_response("INVALID_PATH", "Untracking path is invalid")
            return jsonify(response)
        response = success_response(path)
        return jsonify(response)

    @http_api.get("/api/v1/files/subscriptions")
    def list_subscriptions():
        subscriptions = core_service.list_file_subscriptions()
        response = success_response(subscriptions)
        return jsonify(response)

    @http_api.errorhandler(404)
    def handle_not_found(error):
        response = fail_response("NOT_FOUND", "Endpoint Not Found")
        return jsonify(response), 404

    @http_api.errorhandler(Exception)
    def handle_core_error(error):
        response = fail_response("CORE_ERROR", "Internal Server Error")
        return jsonify(response), 500

    return http_api
