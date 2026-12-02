import CoreLocation
import Darwin
import UIKit

@MainActor
final class DriverLocationTracker: NSObject, CLLocationManagerDelegate {
    struct Status: Encodable, Equatable {
        let state: String
        var recordedAt: String? = nil
        var message: String? = nil
        var attendanceId: String? = nil
    }

    private struct Shift: Equatable {
        let token: String
        let attendanceId: UUID
    }

    private static let recordURL = URL(string: "https://hdwjwtmbsxfjrlvicgnn.supabase.co/rest/v1/rpc/dbmt_driver_record_location")!
    private static let publishableKey = "sb_publishable_40Sg1P9a5KKA-2pXtzXJZA_qSXDqPZg"
    private static let interval: TimeInterval = 600
    private static let retryDelay: TimeInterval = 60
    private static var elapsedTime: TimeInterval {
        TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1_000_000_000
    }

    var onStatusChange: ((Status) -> Void)?
    private(set) var status = Status(state: "inactive")

    private let manager = CLLocationManager()
    private let fixManager = CLLocationManager()
    private let session = URLSession(configuration: .ephemeral)
    private var shift: Shift?
    private var rejectedShift: Shift?
    private var permissionRequested = false
    private var timer: Timer?
    private var submission: Task<Void, Never>?
    private var freshFixAfter = Date.distantPast
    private var latestLocation: CLLocation?
    private var nextAttempt = TimeInterval.zero
    private var nextFixRequest = TimeInterval.zero
    private var lastRecordedAt: String?

    override init() {
        super.init()
        manager.delegate = self
        manager.activityType = .automotiveNavigation
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        manager.distanceFilter = kCLDistanceFilterNone
        manager.pausesLocationUpdatesAutomatically = false
        manager.showsBackgroundLocationIndicator = true
        fixManager.delegate = self
        fixManager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    func start(token: String, attendanceId: UUID, interactive: Bool) {
        let requested = Shift(token: token, attendanceId: attendanceId)
        guard requested != rejectedShift else {
            onStatusChange?(status)
            return
        }
        if shift != requested {
            stopSampling()
            shift = requested
            rejectedShift = nil
            nextAttempt = 0
            lastRecordedAt = nil
        }
        let previousStatus = status
        refreshAuthorization(interactive: interactive)
        if status == previousStatus { onStatusChange?(status) }
    }

    func stop() {
        stopSampling()
        shift = nil
        rejectedShift = nil
        lastRecordedAt = nil
        publish(Status(state: "inactive"))
    }

    func refreshAuthorization(interactive: Bool = false) {
        guard shift != nil else { return }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            guard timer == nil, UIApplication.shared.applicationState == .active else { return }
            freshFixAfter = Date()
            manager.allowsBackgroundLocationUpdates = true
            fixManager.allowsBackgroundLocationUpdates = true
            manager.startUpdatingLocation()
            nextFixRequest = Self.elapsedTime + 5
            let timer = Timer(timeInterval: 5, target: self, selector: #selector(submitIfDue), userInfo: nil, repeats: true)
            RunLoop.main.add(timer, forMode: .common)
            self.timer = timer
            publish(Status(state: "tracking", recordedAt: lastRecordedAt))
        case .notDetermined:
            publish(Status(state: "permission_required", message: "출근 중 위치를 기록하려면 위치 권한을 허용해주세요."))
            if !permissionRequested, UIApplication.shared.applicationState == .active {
                permissionRequested = true
                manager.requestWhenInUseAuthorization()
            }
        case .denied, .restricted:
            stopSampling()
            publish(Status(state: "permission_required", message: "iPhone 설정에서 배송기사 앱의 위치 권한을 허용해주세요."))
            if interactive, UIApplication.shared.applicationState == .active,
               let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
            }
        @unknown default:
            stopSampling()
            publish(Status(state: "error", message: "위치 권한을 확인할 수 없습니다."))
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager === self.manager else { return }
        if manager.authorizationStatus != .notDetermined { permissionRequested = false }
        refreshAuthorization()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard shift != nil, timer != nil else { return }
        for location in locations where CLLocationCoordinate2DIsValid(location.coordinate) && location.horizontalAccuracy >= 0 {
            if location.timestamp >= freshFixAfter && location.timestamp > (latestLocation?.timestamp ?? .distantPast) {
                latestLocation = location
            }
        }
        submitIfDue()
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard shift != nil, timer != nil else { return }
        if (error as? CLError)?.code == .denied {
            refreshAuthorization()
        } else if submission == nil {
            publish(Status(state: "error", recordedAt: lastRecordedAt, message: "위치를 확인하는 중입니다. GPS 신호가 잡히면 자동으로 다시 시도합니다."))
        }
    }

    private func stopSampling() {
        timer?.invalidate()
        timer = nil
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        fixManager.stopUpdatingLocation()
        fixManager.allowsBackgroundLocationUpdates = false
        submission?.cancel()
        submission = nil
        latestLocation = nil
    }

    private func publish(_ next: Status) {
        var scoped = next
        scoped.attendanceId = next.attendanceId ?? shift?.attendanceId.uuidString.lowercased()
        guard status != scoped else { return }
        status = scoped
        onStatusChange?(scoped)
    }

    private func reject(_ rejected: Shift, message: String) {
        stopSampling()
        shift = nil
        lastRecordedAt = nil
        rejectedShift = rejected
        publish(Status(state: "inactive", message: message, attendanceId: rejected.attendanceId.uuidString.lowercased()))
    }

    // Location callbacks keep supplying fresh fixes while the native session is active.
    // The server remains authoritative about the earliest time another point can be saved.
    @objc private func submitIfDue() {
        let uptime = Self.elapsedTime
        guard timer != nil, submission == nil, let shift, uptime >= nextAttempt else { return }
        guard let location = latestLocation, abs(location.timestamp.timeIntervalSinceNow) <= 90 else {
            if uptime >= nextFixRequest {
                nextFixRequest = uptime + 30
                // The continuous manager keeps the background session alive while a stationary device gets a fresh fix.
                fixManager.requestLocation()
            }
            return
        }

        submission = Task { [weak self] in
            guard let self else { return }
            do {
                let result = try await record(shift: shift, location: location)
                guard !Task.isCancelled, self.shift == shift else { return }
                submission = nil
                switch result.code {
                case "inactive_shift":
                    reject(shift, message: "현재 위치를 기록할 근무가 없습니다.")
                case "session_expired":
                    reject(shift, message: "로그인이 만료되었습니다. 다시 로그인해주세요.")
                default:
                    guard result.ok, let recordedAt = result.recordedAt else { throw RecordError.invalidResponse }
                    lastRecordedAt = recordedAt
                    let delay = result.retryAfterMs.map { Double($0) / 1000 } ?? Self.interval
                    nextAttempt = Self.elapsedTime + max(1, min(Self.interval, delay))
                    publish(Status(state: "tracking", recordedAt: recordedAt))
                }
            } catch {
                guard !Task.isCancelled, self.shift == shift else { return }
                submission = nil
                if (error as? RecordError) == .unauthorized {
                    reject(shift, message: "로그인이 만료되었습니다. 다시 로그인해주세요.")
                } else {
                    nextAttempt = Self.elapsedTime + Self.retryDelay
                    publish(Status(state: "error", recordedAt: lastRecordedAt, message: "위치를 저장하지 못했습니다. 연결을 확인한 뒤 자동으로 다시 시도합니다."))
                }
            }
        }
    }

    private func record(shift: Shift, location: CLLocation) async throws -> RecordResult {
        var request = URLRequest(url: Self.recordURL)
        request.httpMethod = "POST"
        request.timeoutInterval = 12
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(Self.publishableKey, forHTTPHeaderField: "apikey")
        request.httpBody = try JSONEncoder().encode(RecordPoint(
            p_token: shift.token, p_attendance_id: shift.attendanceId,
            p_latitude: location.coordinate.latitude, p_longitude: location.coordinate.longitude,
            p_accuracy_m: location.horizontalAccuracy
        ))
        let (data, response) = try await session.data(for: request)
        guard let statusCode = (response as? HTTPURLResponse)?.statusCode else { throw RecordError.invalidResponse }
        if statusCode == 401 { throw RecordError.unauthorized }
        guard (200..<300).contains(statusCode) else { throw RecordError.invalidResponse }
        return try JSONDecoder().decode(RecordResult.self, from: data)
    }

    private struct RecordPoint: Encodable {
        let p_token: String
        let p_attendance_id: UUID
        let p_latitude: Double
        let p_longitude: Double
        let p_accuracy_m: Double
    }

    private struct RecordResult: Decodable {
        let ok: Bool
        let code: String?
        let recordedAt: String?
        let retryAfterMs: Int?
    }

    private enum RecordError: Error {
        case unauthorized
        case invalidResponse
    }
}
